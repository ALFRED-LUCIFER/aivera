# Monitoring: alerts, dashboards and what to do when one fires

Built in AIV-P1-124 (#583). The Bicep is `infra/modules/alerts.bicep` and `infra/modules/workbook.bicep`; the KQL of every log alert and workbook tile is in `infra/monitoring/*.json`, where `infra/scripts/monitoring.test.mjs` checks it counts with `sum(itemCount)` and reads no candidate value. Production on-call is AIV-P5-010 (#194).

## Routing

| Group                | Action group           | Severity | Goes to                                  | Who acts                                  |
| -------------------- | ---------------------- | -------- | ---------------------------------------- | ----------------------------------------- |
| non-prod (dev, test) | `ag-credalent-nonprod` | 3        | `ALERT_EMAIL` at apply: the team address | the developer on duty, next working hours |
| pilot                | `ag-credalent-pilot`   | 1–2      | `ALERT_EMAIL` at apply: the owner        | the owner, the same day                   |

Email only. SMS or push are the owner's choice: add a receiver to the action group in the portal, then the same in `alerts.bicep`, so the next apply keeps it. No address is committed: the owner's shell supplies it (`infra/README.md`).

Every span and log from web and worker carries `deployment.environment` (`dev`, `test` or `pilot`), and their cloud role is `credalent-web-<env>` or `credalent-worker-<env>`, so one shared workspace still separates dev from test; metrics and exception items carry the role only. The AI service writes the same key on its JSON log lines. Traces are sampled at `TELEMETRY_SAMPLING_RATIO`: 1 in dev and test, 0.5 in the pilot. Each kept item carries `itemCount`; count with `sum(itemCount)`, never `count()`.

## Dashboards

One workbook per environment, "Credalent monitoring · `<env>`", in the resource group (portal: Monitor, Workbooks). Every tile is a count, rate, latency or percentage marked "observed": requests, 5xx rate and p95 latency per route, readiness answers, availability results per location, queue depth and dead letters per queue, database CPU, storage, connections and credits, ingestion against the daily cap, and spend against the budget.

A second workbook per environment, "Credalent AI quality · `<env>`" (AIV-P1-125, tiles in `infra/monitoring/workbook-ai-quality.json`), shows the AI without any candidate data. Per task, prompt template version and deployment: calls, ok rate, schema-reject rate, citation-failure rate, p95 latency, tokens and cost. Also the fallback rate per task (a template shown in place of the answer), today's tokens and cost per workspace id and job id (map an id to a workspace in the operator console), CV parses and document reads by outcome, and queue lag p95 per queue. AI calls are `dependencies` named `ai structured <task>` (one per call, with `credalent.ai.outcome`), `ai chat <task>` (each model attempt, with tokens and `credalent.ai.cost_usd_micros`) and `ai fallback <task>`.

## The alerts

All checks below are read-only and select ids and counts only. Set `RG=rg-credalent-nonprod` (or `rg-credalent-pilot`) and `ENV=dev|test|pilot`. KQL runs in the environment's Application Insights (`appi-credalent-$ENV`, Logs) unless it says the workspace.

### `alert-credalent-web-5xx-<env>`: web 5xx rate above 2% over 5 minutes

1. Which routes fail: `requests | where timestamp > ago(30m) | summarize failed = sumif(itemCount, toint(resultCode) >= 500), total = sum(itemCount) by name, resultCode | where failed > 0 | order by failed desc`
2. Which exception types: `exceptions | where timestamp > ago(30m) | summarize n = sum(itemCount) by type, cloud_RoleName`
3. Did a deploy just happen: `az containerapp revision list -g $RG -n ca-credalent-web-$ENV --query '[].{name:name, created:properties.createdTime, active:properties.active}' -o table`

### `alert-credalent-web-readiness-<env>` and `alert-credalent-availability-<env>`: `/api/ready` failing

The readiness alert counts 5xx answers to the platform's probe; the availability test calls `GET /api/ready` from outside (one location every 15 minutes in non-prod; three every 5 minutes in the pilot, alerting when two fail). The answer names a failing dependency (`postgres`) and nothing else.

1. What the test saw: `availabilityResults | where timestamp > ago(1h) | summarize failed = sumif(itemCount, success == 0), runs = sum(itemCount) by location`
2. Is the app running: `az containerapp replica list -g $RG -n ca-credalent-web-$ENV --query '[].{name:name, state:properties.runningState}' -o table`
3. Is the database up: `az postgres flexible-server show -g $RG -n <postgresServerName> --query state -o tsv` (then the database alerts below).

### `alert-credalent-dead-letters-<env>`: a message in a dead-letter queue

1. Which queue: `az servicebus queue list -g $RG --namespace-name <serviceBusNamespace> --query '[].{queue:name, dead:countDetails.deadLetterMessageCount}' -o table`
2. Why: `traces | where timestamp > ago(1h) and cloud_RoleName == "credalent-worker-$ENV" and severityLevel >= 3 | summarize n = sum(itemCount) by tostring(customDimensions["code"])`
3. The queue's ids are opaque; the fix is in the consumer, then drain the dead-letter queue (`apps/backend/worker` README).

### `alert-credalent-psql-<cpu|storage|connections|failed|credits>-<group>`: the shared server

The group's server serves both dev and test in non-prod: one environment can starve the other (ADR-017 point 5).

1. The metric's last hour: `az monitor metrics list --resource <server id> --metric cpu_percent storage_percent active_connections connections_failed cpu_credits_remaining --interval PT5M --offset 1h -o table`
2. Connections per role (as an Entra admin): `select usename, count(*) from pg_stat_activity group by usename;` Each environment's roles have a `CONNECTION LIMIT` (`infra/scripts/bootstrap-db.sh`).
3. Failed connections usually mean a wrong identity or a missing grant after a deploy; check the last migrate job: `az containerapp job execution list -g $RG -n job-credalent-migrate-$ENV -o table`.

Credits below 20% means the server runs at its base CPU soon; storage above 80% grows automatically (`autoGrow`) but costs more.

### `alert-credalent-ingestion-cap-<group>`: ingestion above 80% of the daily cap

At 100% the workspace stops ingesting until its daily reset hour (`az monitor log-analytics workspace show -g $RG -n log-credalent-<group> --query workspaceCapping.quotaNextResetTime`), and every log alert goes quiet with it; the metric alerts (availability, database, dead letters) keep working. The alert counts a rolling 24 hours, so it fires early rather than late.

1. What is ingesting (the workspace): `Usage | where TimeGenerated > ago(1d) and IsBillable | summarize mb = sum(Quantity) by DataType | order by mb desc`
2. Which app: `AppTraces | where TimeGenerated > ago(1d) | summarize n = sum(ItemCount) by AppRoleName`
3. Is sampling set: `az containerapp show -g $RG -n ca-credalent-web-$ENV --query "properties.template.containers[0].env[?name=='TELEMETRY_SAMPLING_RATIO'].value" -o tsv`

### Budget `budget-credalent-<group>`: 80% or 100% spent, or a forecast over 100%

1. What costs most: Cost Management, Cost analysis, grouped by resource, for the resource group (read-only).
2. Did a replica count change: `az containerapp list -g $RG --query '[].{name:name, min:properties.template.scale.minReplicas}' -o table`
3. AI spend: the operator console's AI budget page.

### AI quality (AIV-P1-125): `alert-credalent-ai-schema-rejected-<env>`, `-ai-citation-rejected-`, `-ai-fallback-`, `-cv-parse-failed-`, `-queue-lag-`, `-ai-cost-`

Every rate alert needs at least 20 calls (or parse attempts, or messages) in its window, so one call cannot fire it. The CV parse rate counts attempts: a delivery retried after a transient failure counts again. The AI service's own outcome lines go to the Container Apps console logs (`ContainerAppConsoleLogs_CL`), not to Application Insights, so these alerts and the workbook count the calls as `@credalent/ai` sees them. The alert names the task and prompt version, or the queue, and never a candidate, prompt or answer. Thresholds, owner to confirm: schema rejections above 10% of a task's calls over 1 hour; citation failures above 5%; fallbacks above 20%; CV parse failures above 10%; queue lag p95 above 10 minutes over 15 minutes; AI cost in one UTC day above `aiDailyCostUsd` ($2 by default; ADR-017 names no daily figure).

1. Which version and outcome: `dependencies | where timestamp > ago(2h) and name startswith "ai structured " | summarize n = sum(itemCount) by tostring(customDimensions["credalent.ai.task"]), tostring(customDimensions["credalent.ai.template_version"]), tostring(customDimensions["credalent.ai.outcome"])`. A new version right before the rise points at the prompt change; run its eval set (`pnpm ai:eval`).
2. Which rules a schema rejection broke (paths and codes only): `traces | where timestamp > ago(2h) and message == "ai schema mismatch" | summarize n = sum(itemCount) by tostring(customDimensions["credalent.ai.schema_rules"])`.
3. Model health: `dependencies | where timestamp > ago(2h) and name startswith "ai chat " | summarize n = sum(itemCount) by tostring(customDimensions["credalent.ai.outcome"]), tostring(customDimensions["error.type"])`. For cost, the workbook's per-workspace tile names the ids; for queue lag, the dead-letter checks above and the worker's replica.

## Silencing a known window

For planned work (an upgrade, a reseed), the owner adds an alert processing rule that suppresses notifications for the window; alerts still fire and show in the portal:

```sh
az monitor alert-processing-rule create -g $RG -n silence-<reason> --rule-type RemoveAllActionGroups \
  --scopes /subscriptions/<sub>/resourceGroups/$RG --schedule-start-datetime '<YYYY-MM-DD HH:MM:SS>' \
  --schedule-end-datetime '<YYYY-MM-DD HH:MM:SS>' --description '<why>'
```

Delete it afterwards (`az monitor alert-processing-rule delete -g $RG -n silence-<reason>`).

## After the apply (owner)

1. Apply as in `infra/README.md` (dev, then test; the pilot as in its runbook), with the same `ALERT_EMAIL` for dev and test.
2. Non-prod's earlier per-environment action groups are no longer used: `az monitor action-group delete -g rg-credalent-nonprod -n ag-credalent-dev`, then `-n ag-credalent-test`.
3. Test the availability alert once, on test. A broken revision would never take traffic (single revision mode keeps the old one until the new one is ready), so close the door instead: `az containerapp ingress disable -g rg-credalent-nonprod -n ca-credalent-web-test`, wait for the action group's email (up to about 30 minutes at one location every 15 minutes), then `az containerapp ingress enable -g rg-credalent-nonprod -n ca-credalent-web-test --type external --target-port 3000 --transport auto` (check the port in `infra/modules/web.bicep`), or re-apply test. Record the times on #583.

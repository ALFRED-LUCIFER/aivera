# ADR-017: Credalent's own environments in UAE North: non-prod (dev and test on one PostgreSQL server) and pilot

- **Status:** Accepted, 29 Nov 2026, with the owner's written approval on #715. The owner decided the shape that day: one Credalent footprint, everything in UAE North, dev and test sharing one PostgreSQL server, the cheapest tiers, the old dev deleted rather than migrated, and answered the open questions (the last section). Built in AIV-P1-121 (#716).
- **Ticket:** AIV-P1-120 (#579), epic AIV-P1-E12 (#578).
- **Supersedes:** [ADR-008](ADR-008-dev-environment-shares-medvya-dev.md) in full. **Revisits:** [ADR-011](ADR-011-dev-ai-in-uae-north-global.md) (point 4).

## Context

Dev lives inside Medvya's resource group in Central India and borrows Medvya's PostgreSQL server, VNet and Log Analytics workspace (ADR-008). That kept dev at about $8–13 a month (the `infra/README.md` cost table; ADR-008's first estimate of $0–1 predates the worker, alerts and AI), but a Medvya incident takes Credalent down, the shared log cap couples the two products, Medvya's location policy blocks UAE resources, and there is no test environment between dev and the pilot.

The subscription ("Subscription 1") is **Pay-As-You-Go** (`quotaId PayAsYouGo_2014-09-01`, checked 29 Nov 2026), not an Azure free account, so the 12-month free PostgreSQL B1ms offer does not apply. The always-free grants that do apply: Container Apps 180,000 vCPU-s, 360,000 GiB-s and 2 million requests a month per subscription; Log Analytics 5 GB a month per billing account; Event Grid 100,000 operations; Entra External ID under 50,000 monthly active users; managed identities. The Container Apps grant and the Log Analytics allowance are shared with Medvya's resources while Credalent stays in the same subscription and billing account (open question 2).

Dev holds synthetic data only (AGENTS.md 1.1), so nothing in it needs moving: the new environments are built empty and seeded from `tools/seed`.

## Decision

1. **Environments.**

   | Environment | Resource group                    | Region   | Data class  | PostgreSQL server and database                         | Database login roles                        | AI deployments and type (see 4)                                                                                          | Sign-in tenant                    | Deploy and approval                                                     |
   | ----------- | --------------------------------- | -------- | ----------- | ------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------------- |
   | local       | none (a developer's machine)      | n/a      | synthetic   | Docker PostgreSQL 17                                   | `packages/db/sql/roles.sql`                 | fake AI                                                                                                                  | mock sign-in                      | `pnpm dev`                                                              |
   | dev         | `rg-credalent-nonprod`            | uaenorth | `synthetic` | `psql-credalent-nonprod-<6>`, database `credalent_dev` | `credalent_dev_app`, `_migrator`, `_relay`  | `ai-credalent-nonprod-<6>`: `gpt-main` GlobalStandard, `embedding-main` Standard, `gpt-judge` GlobalStandard (eval only) | `credalentdev` External ID tenant | `deploy-dev`, manual on the owner's word (CLAUDE.md 5)                  |
   | test        | `rg-credalent-nonprod`            | uaenorth | `synthetic` | the same server, database `credalent_test`             | `credalent_test_app`, `_migrator`, `_relay` | the same resource and deployments                                                                                        | the same tenant, its own app      | automatic after dev's smoke test, same image digest (#581); no approval |
   | pilot       | `rg-credalent-pilot` (AIV-P1-096) | uaenorth | `personal`  | its own server, never shared                           | its own set                                 | its own resource; type decided in AIV-P1-131                                                                             | its own tenant (open question 7)  | manual, protected `pilot` environment, the owner approves               |
   | prod        | later: AIV-P5-010 (#194)          | uaenorth | `personal`  | its own                                                | its own                                     | its own                                                                                                                  | its own                           | later                                                                   |

   Nothing crosses from pilot to non-prod or back: no data, database, vault, identity or backup. Only container images move, by digest.

2. **No Medvya dependency.** Credalent owns every resource it uses. Nothing references `rg-medvya-dev-in` or any resource in it. The current dev is deleted, not migrated, by the owner's runbook [`retire-legacy-dev.md`](../runbooks/retire-legacy-dev.md) (AIV-P1-129, #588), only after the new non-prod environment works (its preconditions).

3. **Region.** Every Azure resource and every backup is in UAE North; geo-redundant backup is off. Two named exceptions, both Microsoft limits, both synthetic-only in non-prod: the External ID tenant's directory data sits in Europe (for country AE the API accepts only `Europe`), and chat inference may be Global Standard (point 4).

4. **AI.** One AI resource for non-prod, shared by dev and test. On 24 and 29 Nov 2026 (`az cognitiveservices model list -l uaenorth`, #579) `gpt-4.1-mini` was offered in UAE North as GlobalStandard, DeveloperTier and GlobalProvisionedManaged only: no regional `Standard`, no `DataZoneStandard`, no regional `ProvisionedManaged`. `gpt-4.1` (the eval judge `gpt-judge`) and `gpt-4o` add regional `ProvisionedManaged`, but no regional `Standard`. Regional pay-per-token exists only for the embedding and whisper models. The options:
   - (a) a chat model offered as regional `Standard` in UAE North, adopted only after the eval set passes with it (AGENTS.md 3.12); none is offered today;
   - (b) a documented, synthetic-data-only exception: non-prod runs `gpt-main` and `gpt-judge` on GlobalStandard, and `embedding-main` stays regional `Standard`;
   - (c) Provisioned throughput: regional, but only for `gpt-4.1` or `gpt-4o`, so it also changes the model (eval set first), at a fixed hourly cost far above this budget.

   **Recommended: (b)**, until the owner answers open question 1. Test predicts the pilot's AI behaviour only if test and the pilot run the same model and version, whatever deployment type each has; the pilot's type is AIV-P1-131. ADR-011's outcome follows the choice: amended to name non-prod if (b), superseded if (a) or (c).

5. **One PostgreSQL server for dev and test.** Burstable B1ms, PostgreSQL 17 (ADR-001), 32 GB, private access through the VNet, Entra sign-in only, geo-redundancy off. Databases `credalent_dev` and `credalent_test`.
   - Applied migrations name the roles `aivera_migrator`, `aivera_app`, `aivera_relay` and `aivera_public`, and PostgreSQL roles are server-wide. So those four become **NOLOGIN group roles**, and each environment gets its own **login** roles mapped to its own managed identities (`credalent_dev_app`, `credalent_dev_migrator`, `credalent_dev_relay`, and the `credalent_test_*` set). Each login role is a member of its group role with `SET`, and each connection switches to the group role at start, so policies, grants and `current_user = 'aivera_public'` checks behave as today.
   - **`CONNECT` on each database is granted to that environment's login roles only, and is revoked from `PUBLIC`.** That grant is the isolation boundary between dev and test; the bootstrap prints, for every role, which databases it can reach.
   - Per-role `CONNECTION LIMIT`s add up to less than the server's `max_connections`: 70 on `Standard_B2ats_v2`, set in Bicep (the default is 25, 15 of them reserved for Azure), so each environment gets 23 app, 2 relay and 2 migrator connections.
   - Risks, accepted for synthetic data: one outage, one CPU-credit pool and one storage limit for both environments; a server restart or upgrade hits both; a wrong `GRANT CONNECT` to a group role breaks isolation (the bootstrap check catches it).

6. **Per environment** (dev and test each): web, worker, AI service and migrate job, managed identities, Key Vault, Application Insights, Service Bus Basic, a storage account, Communication Services email and the alerts. **Shared by both:** one Container Apps environment `cae-credalent-nonprod` (workload profiles, Consumption only, on a /27; answer 8), the VNet `vnet-credalent-nonprod` (subnets `snet-credalent-nonprod`, `snet-credalent-nonprod-psql`), the PostgreSQL server, one Log Analytics workspace `log-credalent-nonprod` and the AI resource.

7. **Cheapest tiers.** The AI service scales to zero. The web app keeps one replica (owner, 30 Nov 2026): at zero, the first click after five idle minutes waited on a cold start and failed. Test's worker runs at `minReplicas 0` and is started by the test stage, so only dev's worker runs all month. Log Analytics has a daily cap of 0.15 GB, which keeps the month under the 5 GB free allowance. A monthly budget alert at $40 goes to the owner: below the always-on estimate on purpose, so drift towards it is noticed. With the web replicas (AIV-P1-189) it will fire every month; it stays at $40 until the first invoice sets the real figure.

8. **Telemetry.** Stay on OpenTelemetry with the Azure Monitor distro, sending to Application Insights: one Application Insights per environment, on the shared workspace. Every span and log carries `deployment.environment` (metrics by their cloud role name, `credalent-<service>-<env>`). Sampling: 100% in dev and test (low volume, under the cap); the pilot's ratio is set in AIV-P1-124 (#583): 0.5 (`TELEMETRY_SAMPLING_RATIO`), with a 1 GB daily cap on the pilot's workspace, revised from observed volume. The availability test on `/api/ready` runs from Azure's probe locations, none of which is in the UAE (West Europe; the pilot adds North Europe and Southeast Asia): an unauthenticated GET that sends no data, whose results are stored in UAE North. The in-process allowlist redaction (`packages/observability`) is unchanged.

   | Option                                     | Where data lives       | Cost                                  | Effort and risk                                          | Redaction                         | Verdict                                                          |
   | ------------------------------------------ | ---------------------- | ------------------------------------- | -------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
   | Azure Monitor (OTel distro → App Insights) | UAE North, same RBAC   | $0 under the 5 GB a month allowance   | Already built and alerting; code uses the OTel API       | In-process allowlist, in place    | **Chosen**                                                       |
   | OTel Collector to a neutral backend        | Depends on the backend | A collector per environment + backend | One more component to secure and upgrade                 | In-process, plus a second filter  | Not now; the exit path if the vendor changes                     |
   | Self-hosted Grafana stack                  | UAE North if run there | Four always-on services               | Storage, backups, upgrades and on-call for a team of one | In-process                        | Rejected                                                         |
   | Hosted free tier                           | Usually US or EU       | Free within small quotas              | Quotas and retention change without notice               | Opaque ids still leave the region | Rejected for the pilot (AGENTS.md 1.10); not worth a split stack |

9. **Learning data.** Product-quality signals live in the database, workspace-scoped, under RLS and audited, with opaque ids and reason codes. Telemetry stays aggregate-only (AGENTS.md 1.2). Eval sets only ever get synthetic cases (AGENTS.md 1.1).

## Monthly cost (non-prod, UAE North list prices, Azure Retail Prices API, 29 Nov 2026, USD; verify against the first invoice)

| Item                                                                       | Basis                                                                                                  | Always on  | Cheapest setup (point 7, DB stopped nights and weekends) |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------- | -------------------------------------------------------- |
| PostgreSQL B1ms compute                                                    | $0.02 an hour (the `B1MS` row; the 24 Nov $0.02574 row is a v2 size)                                   | $14.60     | about $5 (about 260 hours)                               |
| PostgreSQL storage, 32 GB                                                  | $0.138 a GB-month; backup free up to the storage size                                                  | $4.42      | $4.42                                                    |
| Dev worker, 0.25 vCPU / 0.5 GiB, always on                                 | $0.000024 a vCPU-s active, $0.000003 a GiB-s, after the free grant (if Medvya's apps have not used it) | $5–14      | $5–14                                                    |
| Test worker                                                                | the same, when on                                                                                      | $5–14      | under $1 (only during test runs)                         |
| Web, dev and test, 0.5 vCPU / 1 GiB, one replica each                      | $0.000003 a vCPU-s and a GiB-s idle (2.63 million s a month), active seconds billed on top             | about $24  | about $24                                                |
| AI service, migrate jobs                                                   | scale to zero; their active seconds are billed                                                         | under $1   | under $1                                                 |
| Log Analytics + Application Insights                                       | 5 GB a month free, then $3.29 a GB                                                                     | $0         | $0 (daily cap)                                           |
| Log search alerts (2 per environment)                                      | about $1.50 + $0.50 each pair                                                                          | about $4   | about $2 (alerts on dev only)                            |
| AI (pay per token)                                                         | gpt-4.1-mini $0.40 / $1.60 per million in/out                                                          | $1–3       | $1–3                                                     |
| Key Vault, Service Bus Basic, storage, email, Event Grid, identities, VNet | per operation or free                                                                                  | under $1   | under $1                                                 |
| Entra External ID                                                          | free under 50,000 monthly active users                                                                 | $0         | $0                                                       |
| **Total**                                                                  |                                                                                                        | **$59–79** | **$42–54**                                               |

Nothing here can be free: a PostgreSQL server is the one fixed cost, and this subscription has no free-account offer. The two figures that carry most of the uncertainty are the always-on worker (the relay polls the outbox every second, so it may never bill at the idle rate) the Container Apps environment, which must show no management charge on the first invoice, and the two web replicas: probes and telemetry may keep them above the idle threshold, which would bill them at the active rate, about $79 a month for both instead of $24.

## Consequences

- Credalent pays for its own server, VNet and logs: about $42–54 a month instead of $8–13 on Medvya's (the always-on web replicas, AIV-P1-189, add about $24).
- The new environments come up first; the old dev is deleted only after (the runbook's preconditions), so dev is never down. The address changes, so the Entra and Google redirect URIs and `AUTH_URL` change with it.
- Fresh secrets everywhere: `auth-secret`, `notifications-encryption-key` and `acs-webhook-key` are generated again, the Entra and Google client secrets and the GitHub App key are issued again at their source. Nothing encrypted under the old keys survives, which is fine: the data is reseeded.
- Every new server, the pilot's too, is PostgreSQL 17 (`infra/modules/network.bicep`); migrations stay PostgreSQL 16-compatible only until the old dev server is gone.
- B1ms is not offered for new servers in UAE North on this subscription (refused twice, 29 Nov 2026), so non-prod's server is `Standard_B2ats_v2` (2 burstable vCores at $0.02574 each an hour): about $38 a month instead of $15, which moves the totals above to about $64–84 always on and $54–64 on the cheapest setup (with the web replicas).
- In the same PR as acceptance, and only with the owner's written approval on it: AGENTS.md 1.10's exception names non-prod (dev and test) and this ADR; CLAUDE.md's "Current priority" no longer mentions Medvya dev; ADR-008's status becomes "Superseded by ADR-017"; ADR-011's status records the outcome of point 4.

## Owner's answers, 29 Nov 2026

The owner delegated these ("choose best") and asked for nothing named aivera and for test to double as the demo. Built in AIV-P1-121 (#580).

1. **AI:** option (b), GlobalStandard, one resource shared by dev and test. Claude models were checked the same day: Microsoft Foundry offers them only outside UAE North (East US 2, Sweden Central, global deployments). Claude Haiku 5.5 is about a quarter of gpt-4.1-mini's token price and Claude Sonnet 5.5 about five times it; a switch is its own ticket, with the eval set passing first (AGENTS.md 3.12).
2. **Subscription:** the same Pay-As-You-Go "Subscription 1"; the budget alert watches non-prod.
3. **Database stop:** none; always on, so CI, seeding and demos never wait for a start.
4. **Service Bus:** one Basic namespace per environment (no base fee).
5. **Test's tenant and worker:** test shares dev's sign-in tenant with its own redirect URI; test's worker stays on (one replica) because test is the demo, so uploads are processed while someone is watching. That replaces point 7's on-demand test worker and adds about $5–14 a month.
6. **Tenant name:** a new External ID tenant `credalentdev`; `aiveradev` is deleted with the rest.
7. **The pilot's tenant:** still open; decided before the pilot is applied.
8. **One Container Apps environment for dev and test** (`cae-credalent-nonprod`), chosen the same day: every VNet-integrated environment brings a load balancer and an IP of its own, about $22 a month each, which the cost table above leaves out. Each environment's apps, identities, vault and database stay its own.
9. **Models, tried the same day with the live eval set** (`pnpm ai:eval --live`, then at most `liveTokenCap` tokens a run; each task has its own cap since AIV-P1-211; `--repeat n` may spend n times it):
   - `gpt-main` on **gpt-5.6-luna** (half gpt-4.1-mini's price) **failed**: `AiUnavailable` on 6 long `parseCv` and `mapToCompetency` cases (its reasoning tokens exceed limits set for gpt-4.1-mini), a `draftRequest` naming another person, and 4 of 5 `suggestQuestions` judged off the cited work. `gpt-main` stays gpt-4.1-mini.
   - `gpt-judge` on **gpt-4.1-mini** (the owner's first choice for cost) passed answers built to fail on 4 of 16 judge cases, so non-prod's judge stays **gpt-4.1**: it costs only when an eval runs, so the runs are what to limit.
   - gpt-5.6-terra and o3 for the comparison tasks, and Claude models (outside UAE North on Azure), are later tickets, each through the eval set first.
10. **Budget:** $80 a month on the group (Bicep `budgetAmount`), emailing at 80% spent and at a forecast above 100%; since AIV-P1-124 also at 100% spent, through the group's action group ([monitoring runbook](../runbooks/monitoring.md)).

Not renamed: the database group roles `aivera_app`, `aivera_migrator`, `aivera_relay` and `aivera_public`. Applied migrations, policies and grants name them; they are never shown to anyone. Renaming them is its own migration ticket.

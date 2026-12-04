# Retire the legacy dev environment (aivera, inside Medvya's resource group)

Owner only (AIV-P1-129, #588; decision: [ADR-017](../adr/ADR-017-environments-and-telemetry.md)). The owner decided on 29 Nov 2026 to build Credalent's environments from scratch in UAE North and then delete the old dev. Dev held synthetic data only, so **nothing is migrated**: the new environments are seeded from `tools/seed`.

**Never delete the resource group `rg-medvya-dev-in`, the server `psql-medvya-dev-3afs7i`, the VNet `vnet-medvya-dev-3afs7i` or anything not listed here: they are Medvya's.** Every command below names one Credalent resource exactly.

## 0 · Preconditions: stop if any is missing

Record each on #588 before step 1. If one is missing, **stop: preconditions not met**, and name the missing one on the issue.

1. **The new non-prod environment is live:** applied from AIV-P1-121 (#580), migrated, seeded, and its smoke test (`/api/ready`) green. Recommended: green for 5 working days. The owner may shorten that in writing on #588, since dev holds synthetic data only.
2. **The pilot trial no longer needs the old dev:** the owner signs it off on #588 (CLAUDE.md "Current priority").
3. **Medvya's recorded agreement** (a comment on #588) for the three steps that change Medvya resources: dropping the `aivera` database, dropping the four group roles (`aivera_app`, `aivera_migrator`, `aivera_relay`, `aivera_public`), and removing the subnet `snet-aivera-dev`. Ask at the same time whether `VECTOR` stays in the server's `azure.extensions` allow-list (Credalent added it, AIV-P0-030); remove it only if Medvya says so.
4. **Inventory taken** (read-only), saved on #588, so section 3 can compare:

   ```sh
   az resource list -g rg-medvya-dev-in --query "[].name" -o tsv | LC_ALL=C sort > before.txt
   wc -l < before.txt
   ```

## 1 · What existed (snapshot, 29 Nov 2026)

Kept here so the new environment can be rebuilt without the old one. Secret **names** only; no value is kept anywhere (AGENTS.md 1.11).

**Resource groups.** `rg-medvya-dev-in` (Medvya's, Central India) held the Credalent resources below. `rg-aivera-ai-dev` (UAE North) held the AI resource, `rg-aivera-identity-dev` (UAE North) the External ID tenant. Azure's managed group for `cae-aivera-dev` (`ME_…`) went with the environment.

**Apps** (images on ghcr.io under the repository's old name, built by CI, nothing to keep):

| App                      | Size                           | Scale       | Settings it needed (secrets as `secretref:`)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ca-aivera-web-dev`      | 0.5 vCPU, 1 GiB, external      | 0 to n      | `APP_ENV=dev`, `COMMIT_SHA`, `DATABASE_URL` (role `aivera_app`), `AZURE_CLIENT_ID`, `AZURE_OPENAI_RESOURCE_NAME`, `APPLICATIONINSIGHTS_CONNECTION_STRING`, `AUTH_ENTRA_TENANT_SUBDOMAIN`, `AUTH_ENTRA_TENANT_ID`, `AUTH_ENTRA_CLIENT_ID`, `AUTH_ENTRA_CLIENT_SECRET`, `AUTH_SECRET`, `AUTH_URL`, `PLATFORM_OPERATOR_EMAILS`, `ACS_WEBHOOK_KEY`, `NOTIFICATIONS_ENCRYPTION_KEY`, `AZURE_STORAGE_BLOB_URL`, `MALWARE_SCANNING=off`, `AI_SERVICE_URL`, `AI_SERVICE_AUDIENCE`        |
| `ca-aivera-worker-dev`   | 0.25 vCPU, 0.5 GiB, no ingress | 1 always on | `DATABASE_URL`, `RELAY_DATABASE_URL` (role `aivera_relay`), `AZURE_CLIENT_ID`, `RELAY_CLIENT_ID`, `AZURE_SERVICE_BUS_NAMESPACE`, `APPLICATIONINSIGHTS_CONNECTION_STRING`, `ACS_ENDPOINT`, `EMAIL_SENDER`, `NOTIFICATIONS_ENCRYPTION_KEY`, `AZURE_STORAGE_BLOB_URL`, `MALWARE_SCANNING=off`, `AZURE_OPENAI_RESOURCE_NAME`, `AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT`, `CATALOGUE_EVAL=on`, `GITHUB_APP_ID=5927224`, `GITHUB_APP_INSTALLATION_ID=185974423`, `GITHUB_APP_PRIVATE_KEY` |
| `ca-aivera-ai-dev`       | 0.25 vCPU, 0.5 GiB, internal   | 0 to n      | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AI_SERVICE_AUDIENCE` (app registration `credalent-ai-service-dev`), `AI_SERVICE_ALLOWED_CALLERS` (the web identity's object id), `AZURE_OPENAI_RESOURCE_NAME`, `AI_DEPLOYMENT=gpt-main`                                                                                                                                                                                                                                                   |
| `job-aivera-migrate-dev` | migrate image                  | manual      | role `aivera_migrator` (identity `id-aivera-cicd-dev`)                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Key Vault `kv-aivera-dev-3afs7i` secrets, and where each new value comes from:**

| Secret                                  | New value                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `auth-secret`                           | generate: `openssl rand -base64 32`                                                            |
| `notifications-encryption-key`          | generate (format in `.env.example`); old encrypted rows are gone with the data                 |
| `acs-webhook-key`                       | generate: `openssl rand -hex 32`                                                               |
| `applicationinsights-connection-string` | the new Application Insights resource                                                          |
| `entra-recruiter-client-secret`         | a new secret on the new recruiter app registration ([recruiter sign-in](recruiter-sign-in.md)) |
| `google-client-secret`                  | the Google OAuth client: add a new secret, or reuse the client and update its redirect URIs    |
| `github-app-private-key`                | GitHub App 6061920 → Settings → Private keys → generate a new key                              |
| `platform-operator-emails`              | the owner types the operator list again                                                        |

**Queues** (Service Bus `sb-aivera-dev-3afs7i`): `assessment`, `candidates`, `evidence`, `jobs`, `notifications`. **Blob containers** (`stcredalentdev3afs7i`): `cvs`, `evidence`, `uploads-quarantine`. All are declared in `infra/modules`.

**AI resource `ai-aivera-dev-qmwb53`:** `gpt-main` gpt-4.1-mini 2025-04-14 GlobalStandard 100k TPM; `embedding-main` text-embedding-3-large 1 Standard 100k TPM; `gpt-judge` gpt-4.1 2025-04-14 GlobalStandard 50k TPM; content filter `Microsoft.DefaultV2`.

**Sign-in:** External ID tenant `aiveradev.onmicrosoft.com` (id `88c795fc-1018-45f7-8904-75e1c2991b8f`, data location Europe), recruiter app `463fb57b-570d-4384-b914-1078df012bd8`, user flow `recruiter-signup-signin` (email and password plus Google). Main tenant: app registration `credalent-ai-service-dev` (`api://0811f3b0-c5e1-43b9-b9e9-4a4cd12faa9e`).

**GitHub (`MINDSMITH-AI/credalent`, then owned by the user `ALFRED-LUCIFER`):** variables `AZURE_CLIENT_ID` (the CI/CD identity), `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AI_EVAL_CLIENT_ID`, `AI_EVAL_RESOURCE_NAME`; environment `ai-eval`; federated credential `github-main` on `id-aivera-cicd-dev` for `refs/heads/main`. All are set again from the new deployment's outputs.

## 2 · Delete, in this order

Each step waits for the one before. Run from the repository root, signed in with `az login` as the owner. Steps 3 and 4 are the Medvya-side steps: run them only with precondition 3 recorded.

```sh
rg=rg-medvya-dev-in

# 1. Stop CI from reaching the old environment: the deploy and the post-merge live AI eval.
gh workflow disable deploy-dev
for v in AZURE_CLIENT_ID AI_EVAL_CLIENT_ID AI_EVAL_RESOURCE_NAME; do gh variable delete $v; done
# The pilot sets its own AZURE_CLIENT_ID on its "pilot" environment (deploy-pilot.yml); the repository-level one goes here.
# (AZURE_TENANT_ID and AZURE_SUBSCRIPTION_ID stay if the new environment uses the same subscription; set the rest from its outputs.)

# 2. The apps, so nothing holds a database connection.
for a in ca-aivera-web-dev ca-aivera-worker-dev ca-aivera-ai-dev; do az containerapp delete -g $rg -n $a --yes; done

# 3. Medvya-side, with Medvya's agreement: Credalent's database. Only "aivera"; never "medvya" or "postgres".
az postgres flexible-server db delete -g $rg -s psql-medvya-dev-3afs7i -d aivera --yes

# 4. The four group roles (aivera_app, aivera_migrator, aivera_relay, aivera_public) stay on Medvya's server: their managed identities are deleted (step 10, or by the owner on
#    29 Nov 2026), so nobody can get a token to sign in as them, and they own nothing once step 3 dropped the database.
#    Dropping them needs a SQL session inside Medvya's VNet; ask Medvya to run DROP ROLE for the four if they want them gone.

# 5. Jobs. Check job-seed-load-tmp is Credalent's first: its image must be one of Credalent's ghcr.io images (the repository's old name)
az containerapp job show -g $rg -n job-seed-load-tmp --query "properties.template.containers[0].image" -o tsv
az containerapp job delete -g $rg -n job-seed-load-tmp --yes   # only if the image above is Credalent's
az containerapp job delete -g $rg -n job-aivera-migrate-dev --yes

# 6. The Container Apps environment (Azure removes its managed ME_ group with it), then, Medvya-side, its subnet.
#    The subnet delete can fail with InUseSubnetCannotBeDeleted for a few minutes while Azure releases it: retry.
az containerapp env delete -g $rg -n cae-aivera-dev --yes
az network vnet subnet delete -g $rg --vnet-name vnet-medvya-dev-3afs7i -n snet-aivera-dev

# 7. Alerts and monitoring. Old telemetry stays in Medvya's log-medvya-dev-3afs7i until its retention ends (synthetic only).
az monitor scheduled-query delete -g $rg -n alert-aivera-web-readiness-dev --yes
az monitor scheduled-query delete -g $rg -n alert-aivera-web-5xx-dev --yes
az monitor metrics alert delete -g $rg -n alert-aivera-dead-letters-dev
az monitor action-group delete -g $rg -n ag-aivera-dev
az monitor app-insights component delete -g $rg -a appi-aivera-dev

# 8. Email, queues, storage.
az eventgrid system-topic delete -g $rg -n evgt-aivera-acs-dev --yes
az communication delete -g $rg -n acs-aivera-dev --yes
az communication email domain delete -g $rg --email-service-name acs-email-aivera-dev -n AzureManagedDomain --yes
az communication email delete -g $rg -n acs-email-aivera-dev --yes
az servicebus namespace delete -g $rg -n sb-aivera-dev-3afs7i
az storage account delete -g $rg -n stcredalentdev3afs7i --yes

# 9. Key Vault. Purge protection is on (infra/modules/foundation.bicep), so it cannot be purged: it stays soft-deleted
#    for its retention period and then disappears. Harmless: the new vaults have new names.
az keyvault delete -g $rg -n kv-aivera-dev-3afs7i

# 10. Identities, then the custom role. The role is assignable only at the resource-group scope, so name that scope.
for i in id-aivera-dev id-aivera-cicd-dev id-aivera-relay-dev id-aivera-ai-dev id-aivera-ai-eval-dev; do az identity delete -g $rg -n $i; done
az role definition delete --name "Credalent dev deployer" --scope "$(az group show -n $rg --query id -o tsv)"

# 11. Credalent's own groups: the AI resource (purge it so its name is free), then the AI service's app registration.
az cognitiveservices account delete -g rg-aivera-ai-dev -n ai-aivera-dev-qmwb53
az cognitiveservices account purge -l uaenorth -g rg-aivera-ai-dev -n ai-aivera-dev-qmwb53
az group delete -n rg-aivera-ai-dev --yes
az ad app delete --id "$(az ad app list --filter "displayName eq 'credalent-ai-service-dev'" --query '[0].appId' -o tsv)"
```

**12. The External ID tenant** (portal only, last). Sign in to `aiveradev.onmicrosoft.com` in the Entra admin centre, delete its app registrations, user flows and users, then **Manage tenants → Delete**. After that, `az group delete -n rg-aivera-identity-dev --yes`. Skip this step if ADR-017 open question 6 keeps the tenant.

## 3 · Check that nothing of Credalent's is left, and nothing of Medvya's changed

```sh
az resource list -g rg-medvya-dev-in --query "[].name" -o tsv | LC_ALL=C sort > after.txt
LC_ALL=C comm -13 after.txt before.txt   # what went: Credalent's names only
LC_ALL=C comm -23 after.txt before.txt   # what is new: expect nothing
grep -i -E 'aivera|credalent' after.txt   # expect nothing
az resource list --query "[?tags.product=='aivera'].name" -o tsv   # expect nothing (the new environments are tagged product=credalent)
az postgres flexible-server db list -g rg-medvya-dev-in -s psql-medvya-dev-3afs7i --query "[].name" -o tsv   # no "aivera"
az group list --query "[?contains(name,'aivera')].name" -o tsv   # expect nothing
```

If anything of Medvya's is in the "what went" list, stop and tell Medvya on #588.

## 4 · Rollback

There is no restore: the data was synthetic and the new non-prod environment (precondition 1) already replaces this one. If a step fails half-way, fix its cause and rerun it; every step names one resource and is safe to repeat once the resource is gone. If the new environment turns out not to work before step 2, stop there: re-enable `deploy-dev` (`gh workflow enable deploy-dev`) and set the variables back: `AZURE_CLIENT_ID` from `az identity show -g rg-medvya-dev-in -n id-aivera-cicd-dev --query clientId -o tsv`, `AI_EVAL_CLIENT_ID` the same from `id-aivera-ai-eval-dev`, and `AI_EVAL_RESOURCE_NAME=ai-aivera-dev-qmwb53`.

## 5 · Afterwards

Close #588 when section 3 passes. The new environment's runbook (AIV-P1-130, #589) replaces the dev sections of `infra/README.md`. Still open on #588: the read-only inventory script and its test (the commands in precondition 4 stand in for it).

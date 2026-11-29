# Retire the old dev environment (aivera, inside Medvya's resource group)

Owner only (AIV-P1-129, #588; decision: [ADR-017](../adr/ADR-017-environments-and-telemetry.md)). The owner decided on 29 Nov 2026 to delete the old dev and build Credalent's environments from scratch in UAE North. Dev held synthetic data only, so **nothing is migrated**: the new environments are seeded from `tools/seed`.

**Never delete the resource group `rg-medvya-dev-in`, the server `psql-medvya-dev-3afs7i`, the VNet `vnet-medvya-dev-3afs7i` or anything not listed here: they are Medvya's.** Every command below names one Credalent resource exactly.

## 1 · What existed (snapshot, 29 Nov 2026)

Kept here so the new environment can be rebuilt without the old one. Secret **names** only; no value is kept anywhere (AGENTS.md 1.11).

**Resource groups.** `rg-medvya-dev-in` (Medvya's, Central India) held the Credalent resources below. `rg-aivera-ai-dev` (UAE North) held the AI resource, `rg-aivera-identity-dev` (UAE North) the External ID tenant. `ME_cae-aivera-dev_rg-medvya-dev-in_centralindia` was Azure's managed group for the Container Apps environment.

**Apps** (images `ghcr.io/alfred-lucifer/aivera/<web|worker|ai-service>:<sha>`, built by CI, nothing to keep):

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
| `github-app-private-key`                | GitHub App 5927224 → Settings → Private keys → generate a new key                              |
| `platform-operator-emails`              | the owner types the operator list again                                                        |

**Queues** (Service Bus `sb-aivera-dev-3afs7i`): `assessment`, `candidates`, `evidence`, `jobs`, `notifications`. **Blob containers** (`stcredalentdev3afs7i`): `cvs`, `evidence`, `uploads-quarantine`. All are declared in `infra/modules`.

**AI resource `ai-aivera-dev-qmwb53`:** `gpt-main` gpt-4.1-mini 2025-04-14 GlobalStandard 100k TPM; `embedding-main` text-embedding-3-large 1 Standard 100k TPM; `gpt-judge` gpt-4.1 2025-04-14 GlobalStandard 50k TPM; content filter `Microsoft.DefaultV2`.

**Sign-in:** External ID tenant `aiveradev.onmicrosoft.com` (id `88c795fc-1018-45f7-8904-75e1c2991b8f`, data location Europe), recruiter app `463fb57b-570d-4384-b914-1078df012bd8`, user flow `recruiter-signup-signin` (email and password plus Google). Main tenant: app registration `credalent-ai-service-dev` (`api://0811f3b0-c5e1-43b9-b9e9-4a4cd12faa9e`).

**GitHub (`ALFRED-LUCIFER/credalent`):** variables `AZURE_CLIENT_ID` (the CI/CD identity), `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AI_EVAL_CLIENT_ID`, `AI_EVAL_RESOURCE_NAME`; environment `ai-eval`; federated credential `github-main` on `id-aivera-cicd-dev` for `refs/heads/main`. All are set again from the new deployment's outputs.

## 2 · Delete, in this order

Each step waits for the one before. Run from the repository root, signed in with `az login` as the owner.

```sh
rg=rg-medvya-dev-in

# 0. Stop deploys to the old environment.
gh workflow disable deploy-dev

# 1. Apps and jobs. Check job-seed-load-tmp is Credalent's first: its image must be ghcr.io/alfred-lucifer/aivera/...
az containerapp job show -g $rg -n job-seed-load-tmp --query "properties.template.containers[0].image" -o tsv
for a in ca-aivera-web-dev ca-aivera-worker-dev ca-aivera-ai-dev; do az containerapp delete -g $rg -n $a --yes; done
az containerapp job delete -g $rg -n job-aivera-migrate-dev --yes
az containerapp job delete -g $rg -n job-seed-load-tmp --yes   # only if the image above is Credalent's

# 2. The Container Apps environment (Azure removes ME_cae-aivera-dev_... with it), then its subnet.
az containerapp env delete -g $rg -n cae-aivera-dev --yes
az network vnet subnet delete -g $rg --vnet-name vnet-medvya-dev-3afs7i -n snet-aivera-dev

# 3. Credalent's database on Medvya's server. Only "aivera"; never "medvya" or "postgres".
az postgres flexible-server db delete -g $rg -s psql-medvya-dev-3afs7i -d aivera --yes

# 4. Alerts and monitoring.
az monitor scheduled-query delete -g $rg -n alert-aivera-web-readiness-dev --yes
az monitor scheduled-query delete -g $rg -n alert-aivera-web-5xx-dev --yes
az monitor metrics alert delete -g $rg -n alert-aivera-dead-letters-dev
az monitor action-group delete -g $rg -n ag-aivera-dev
az monitor app-insights component delete -g $rg -a appi-aivera-dev

# 5. Email, queues, storage.
az eventgrid system-topic delete -g $rg -n evgt-aivera-acs-dev --yes
az communication delete -g $rg -n acs-aivera-dev --yes
az communication email delete -g $rg -n acs-email-aivera-dev --yes
az servicebus namespace delete -g $rg -n sb-aivera-dev-3afs7i
az storage account delete -g $rg -n stcredalentdev3afs7i --yes

# 6. Key Vault, then purge it so nothing lingers in soft-delete.
az keyvault delete -g $rg -n kv-aivera-dev-3afs7i
az keyvault purge -n kv-aivera-dev-3afs7i

# 7. Identities. After this, the leftover aivera_* PostgreSQL roles can never sign in again (no identity can get a token for them).
for i in id-aivera-dev id-aivera-cicd-dev id-aivera-relay-dev id-aivera-ai-dev id-aivera-ai-eval-dev; do az identity delete -g $rg -n $i; done

# 8. The custom role (Azure refuses while any assignment still uses it; step 7 removed them).
az role definition delete --name "Credalent dev deployer"

# 9. Credalent's own resource groups: the AI resource (then purge it), then the app registration.
az group delete -n rg-aivera-ai-dev --yes
az cognitiveservices account purge -l uaenorth -g rg-aivera-ai-dev -n ai-aivera-dev-qmwb53
az ad app delete --id "$(az ad app list --display-name credalent-ai-service-dev --query '[0].appId' -o tsv)"
```

**10. The External ID tenant** (portal only, last). Sign in to `aiveradev.onmicrosoft.com` in the Entra admin centre, delete its app registrations, user flows and users, then **Manage tenants → Delete**. After that, `az group delete -n rg-aivera-identity-dev --yes`. Skip this step if ADR-017 open question 6 keeps the tenant.

## 3 · Check that nothing is left

```sh
az resource list --query "[?tags.product=='aivera'].{n:name,g:resourceGroup}" -o table   # expect nothing
az postgres flexible-server db list -g rg-medvya-dev-in -s psql-medvya-dev-3afs7i --query "[].name" -o tsv   # no "aivera"
az group list --query "[?contains(name,'aivera')].name" -o tsv   # expect nothing
```

Medvya's resources must all still be there: `az resource list -g rg-medvya-dev-in --query "[?tags.app=='medvya'] | length(@)"` returns the same count as before step 1 (26 on 29 Nov 2026).

## 4 · Afterwards

The new non-prod environment is built by AIV-P1-121 (#580) and deployed by AIV-P1-122 (#581). Its runbook (AIV-P1-130, #589) replaces the dev sections of `infra/README.md`.

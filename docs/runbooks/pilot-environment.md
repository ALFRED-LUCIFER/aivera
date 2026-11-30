# Pilot environment (UAE North)

AIV-P1-096. The pilot is the dev template (`infra/main.bicep`) with [`infra/pilot.bicepparam`](../../infra/pilot.bicepparam), deployed into its own resource group in UAE North. It holds real candidate data, so AGENTS.md 1.10 applies in full: no shared Medvya resource, no AI inference outside the region, no cross-region replication, malware scanning on. Every step below is the owner's (CLAUDE.md rule 7): agents never apply infrastructure, write Key Vault or change Entra.

## What differs from dev

| Item                                                                                                                                                                                                                                                                                                   | Dev                                                          | Pilot                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resource group, region                                                                                                                                                                                                                                                                                 | `rg-medvya-dev-in`, Central India (AI in `rg-aivera-ai-dev`) | `rg-credalent-pilot`, UAE North, everything in it                                                                                                                                                                                                         |
| Names                                                                                                                                                                                                                                                                                                  | `<type>-aivera-…-dev`, kept because they are live            | `<type>-credalent-…-pilot` (`ca-credalent-web-pilot`, `job-credalent-migrate-pilot`, `kv-credalent-pilot-<5 chars>`, …); database `credalent_pilot`. Only the database roles (`aivera_app` and the others) keep their names: applied migrations name them |
| Log Analytics, VNet, DB                                                                                                                                                                                                                                                                                | Medvya's, referenced                                         | Its own (`infra/modules/network.bicep`): `log-credalent-pilot`, `vnet-credalent-pilot`, `psql-credalent-pilot-<6 chars>`                                                                                                                                  |
| PostgreSQL                                                                                                                                                                                                                                                                                             | Shared B1ms                                                  | Burstable `Standard_B2s`, PostgreSQL 17, private access only, Entra sign-in only, 14-day backups, geo-redundancy off                                                                                                                                      |
| `gpt-main`                                                                                                                                                                                                                                                                                             | Global Standard (ADR-011, synthetic data only)               | Regional Standard in UAE North; never Global                                                                                                                                                                                                              |
| `gpt-judge` (eval judge, AIV-P1-075)                                                                                                                                                                                                                                                                   | gpt-4.1, Global Standard, 50k (ADR-011, synthetic data only) | gpt-4.1-mini, regional Standard, 50k: the same model as the tasks the catalogue eval grades, until gpt-4.1 is on Standard in UAE North                                                                                                                    |
| Pilot mode (AIV-P2-094)                                                                                                                                                                                                                                                                                | On (`pilotMode = true`, the default)                         | On (`pilotMode = true`): the candidate site answers 404 and no price or plan shows. See "Turning pilot mode off" below                                                                                                                                    |
| Malware scanning                                                                                                                                                                                                                                                                                       | Off                                                          | On (`malwareScanning = true`)                                                                                                                                                                                                                             |
| `APP_ENV`, tag `data`                                                                                                                                                                                                                                                                                  | `dev`, `synthetic`                                           | `pilot`, `personal`: no synthetic email band, no fake AI, sign-in, `AUTH_URL` and scanning are required at start                                                                                                                                          |
| GitHub OIDC                                                                                                                                                                                                                                                                                            | `id-aivera-cicd-dev` trusts `main`                           | `id-credalent-cicd-pilot` trusts the `pilot` environment only                                                                                                                                                                                             |
| AI eval identity                                                                                                                                                                                                                                                                                       | `id-aivera-ai-eval-dev`                                      | None: evals never call the pilot's AI                                                                                                                                                                                                                     |
| Deploy workflow                                                                                                                                                                                                                                                                                        | `deploy-dev.yml`                                             | `deploy-pilot.yml`: manual, waits for the owner's approval, deploys only images `deploy-dev` already shipped                                                                                                                                              |
| The parameter file holds names and sizes only. The per-run and tenant values come from the owner's shell when the Azure CLI compiles it: `IMAGE_TAG`, `ALERT_EMAIL`, `ENTRA_TENANT_SUBDOMAIN`, `ENTRA_TENANT_ID` and `ENTRA_RECRUITER_CLIENT_ID`. Secrets live only in the pilot's Key Vault (step 6). |

## Before the first apply

1. **AI in region.** On 19 Nov 2026 UAE North offered gpt-4.1-mini only as Global Standard (ADR-011). Check `az cognitiveservices model list -l uaenorth` for gpt-4.1-mini with the `Standard` SKU, with quota for 150k tokens a minute (`gpt-main` 100k and `gpt-judge` 50k, both gpt-4.1-mini). Without it the apply stops at `gpt-main`, and the web app and worker are not created. Do not switch the pilot to Global Standard: choose Provisioned, another model offered regionally, or a new ADR (launch epic AIV-P5-E03, #34).
2. **Open shortcuts to close before real candidate data** (each is a `shortcut:` in `infra/modules/`): the Defender verdicts on the worker's copies into `cvs` and `evidence`, and an alert on the 50 GB scan cap (`storage.bicep`); the scan topic's access keys (`storage.bicep`); Service Bus Basic with no duplicate detection, and the relay's namespace-wide send role (`messaging.bicep`); the Key Vault public endpoint (`foundation.bicep`); the Azure-managed email domain (`communication.bicep`); Azure OpenAI abuse-monitoring retention (ADR-011). Production WAF, backups and the restore test: AIV-P5-010.

## Owner steps, in order

Sign in with MFA (`az login`, then `az account set -s <subscription>`).

1. **Resource group and providers**, once:

   ```sh
   az group create -n rg-credalent-pilot -l uaenorth --tags product=credalent env=pilot data=personal
   for p in Microsoft.App Microsoft.DBforPostgreSQL Microsoft.Network Microsoft.OperationalInsights Microsoft.Insights \
     Microsoft.KeyVault Microsoft.ManagedIdentity Microsoft.CognitiveServices Microsoft.ServiceBus Microsoft.Communication \
     Microsoft.EventGrid Microsoft.Storage Microsoft.Security; do az provider register -n "$p" --wait; done
   ```

2. **Entra External ID.** Create the pilot's tenant (or decide to reuse dev's, which then holds real recruiters) and its recruiter app registration and user flow as in [recruiter sign-in](recruiter-sign-in.md). The redirect URI `https://ca-credalent-web-pilot.<environment default domain>/api/auth/callback/entra` is known after step 4; add it then. Note the tenant subdomain, tenant id and client id; they go in the shell, not in a file.
3. **Images.** Pick a commit on `main` that `deploy-dev` has shipped (its images are on ghcr.io); its SHA is `IMAGE_TAG`. Only a commit shipped after AIV-P5-030 qualifies: earlier images are under the repository's old owner, where `deploy-pilot` no longer looks.
4. **First apply.** It creates the Key Vault, identities, network, database server and AI resource, then stops at the web app because the vault has no secrets yet:

   ```sh
   export IMAGE_TAG=<sha> ALERT_EMAIL=<team address> ENTRA_TENANT_SUBDOMAIN=<subdomain> \
     ENTRA_TENANT_ID=<tenant id> ENTRA_RECRUITER_CLIENT_ID=<client id>
   az deployment group what-if -g rg-credalent-pilot -n credalent-pilot --mode Incremental -p infra/pilot.bicepparam
   az deployment group create  -g rg-credalent-pilot -n credalent-pilot --mode Incremental -p infra/pilot.bicepparam
   ```

   Check the what-if: every location is `uaenorth` or `global` (ACS, with data location UAE; alerts; the private DNS zone).

5. **Key Vault access.** Give yourself Key Vault Secrets Officer on `kv-credalent-pilot-<5 chars>` (the vault uses RBAC).
6. **Secrets.** Write each one with `az keyvault secret set --vault-name kv-credalent-pilot-<5 chars> --name <name> --value …`, never through a file that is tracked:
   - `entra-recruiter-client-secret`: the recruiter app's client secret from step 2 (note its expiry).
   - `auth-secret`: `openssl rand -base64 32`.
   - `acs-webhook-key`: `openssl rand -hex 32`.
   - `notifications-encryption-key`: `openssl rand -base64 32` (base64, 32 bytes).
   - `platform-operator-emails`: the operators' emails, comma-separated ([operator console](operator-console.md)).
   - Later, only with the matching parameter: `entra-candidate-client-secret` (`entraCandidateClientId`) and `google-client-secret` (`googleClientId`).
7. **Second apply**: the same `create` command. It finishes the web app, worker, email, storage and malware scanning. Then add the redirect URI from step 2 (`webFqdn` output).
8. **PostgreSQL Entra admin.** Add yourself: `az postgres flexible-server microsoft-entra-admin create -g rg-credalent-pilot -s <postgresServerName output> -i <your object id> -u <your sign-in name> -t User`.
9. **Database roles and pgvector:** `sh infra/scripts/bootstrap-db.sh rg-credalent-pilot pilot <postgresServerName output>`. Expect `rolsuper`, `rolbypassrls` and `rolcreaterole` false for all four roles.
10. **GitHub environment `pilot`** (Settings, Environments): required reviewer the owner, deployment branches `main` only, and the variables `AZURE_CLIENT_ID` (`cicdIdentityClientId` output), `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID`. The federated credential `github-pilot` (subject `…:environment:pilot`) is created by the apply; nothing to add in Entra for it.
11. **First migration and deploy:** `gh workflow run deploy-pilot --ref main`, then approve it on the run page. It checks that the commit's `pr` run is green and its images exist, migrates as `aivera_migrator`, deploys web and worker, smoke-tests the public URL, and rolls both back on failure or cancellation. Migrations stay expand-only, as for dev.

## Turning pilot mode off

While `PILOT_MODE=on` (the default, and `pilotMode = true` in `infra/main.bicep` and `infra/pilot.bicepparam`) only recruiters and operators use Credalent: every `/candidates` page, the candidate Auth.js endpoints and `/api/public/jobs` answer 404, the candidate sign-in and sign-up actions refuse before reading anything, the website hides "For candidates", the rubric page hides "View public listing", and the operator console's Plan cells read "Coming soon". The evidence upload page, workspace sign-up and invitations stay open. An invalid value stops the app at start-up.

Turning it off is the owner's step, after the pilot gate (AIV-P2-034). It needs no rebuild: it creates a new revision of the web app.

```sh
az containerapp update -g rg-credalent-pilot -n ca-credalent-web-pilot --set-env-vars PILOT_MODE=off
```

Then set `param pilotMode = false` in `infra/pilot.bicepparam` in a PR, so the next apply does not turn it back on. Dev and test take the same command with their own group and app names. Back on: `--set-env-vars PILOT_MODE=on`.

## Later deploys

Run `deploy-dev` for the commit first (it builds the images), then `deploy-pilot` from `main` and approve. Re-apply the Bicep only when `infra/` changes, with `IMAGE_TAG` set to the commit running now (`az containerapp show -g rg-credalent-pilot -n ca-credalent-web-pilot --query 'properties.template.containers[0].image' -o tsv`), so the apply moves nothing.

## Workspace branding and sending domains (ADR-016)

Every step here is the owner's: DNS, Key Vault and Bicep are never run by an agent (CLAUDE.md 7). None is needed for what AIV-P2-077 built (the name, logo and accent in Settings and on the decision pack): logos use the existing private storage and the existing app routes. The steps below wait on the open decisions in [ADR-016](../adr/ADR-016-workspace-branding.md) points 2, 4, 5 and 6; do each only once its decision is recorded on #519.

1. **Platform sending domain (point 4).** Bicep: add a `CustomerManaged` domain beside `AzureManagedDomain` in `infra/modules/communication.bicep`, link it in `linkedDomains`, and add its sender username. DNS (the platform's zone): the ownership TXT, SPF TXT and both DKIM CNAME records the portal shows for the domain, then a `_dmarc` TXT record with `p=quarantine` or stricter. Verify each record in the portal, then change the worker's `emailSender` output to the new address and re-apply.
2. **Logo in emails (point 2).** Bicep, depending on the option chosen: a public read-only `logos` container (and `allowBlobPublicAccess` on the account) or a separate logos-only storage account in UAE North, or nothing for the app-route and attachment options. No Key Vault secret: the app identity writes with its role.
3. **A workspace's own sending domain (point 5).** Per customer: Bicep adds the domain under the Email Communication Service and links it; the customer's DNS administrator adds the ownership TXT, SPF TXT, two DKIM CNAME and `_dmarc` records; the owner verifies them in the portal. Until verified, that workspace sends from the platform domain.
4. **Candidate page address (point 6).** Subdomains: a wildcard DNS record to the web app and a wildcard certificate imported into Key Vault and bound in `infra/modules/web.bicep`. Paths: nothing.
5. **A customer's own domain (point 6).** Per customer: the customer adds a CNAME to the web app's FQDN and the `asuid.<host>` TXT record with the app's verification id; Bicep adds the hostname to the web app's ingress with a managed certificate.

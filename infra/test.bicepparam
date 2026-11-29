// ADR-017: non-prod's test environment in rg-credalent-nonprod. The shared values (vnetPrefix, postgresSku,
// backupRetentionDays) must match the other non-prod file: both applies write the shared server and VNet.
// Per-run and tenant values come from the owner's shell, so none is committed (infra/README.md).
using 'main.bicep'

param env = 'test'
param location = 'uaenorth'
param vnetPrefix = '10.50.0.0/16'
param postgresSku = 'Standard_B2ats_v2'
param backupRetentionDays = 7

param imageTag = readEnvironmentVariable('IMAGE_TAG')
param alertEmail = readEnvironmentVariable('ALERT_EMAIL')
param entraTenantId = readEnvironmentVariable('ENTRA_TENANT_ID')
param entraRecruiterClientId = readEnvironmentVariable('ENTRA_RECRUITER_CLIENT_ID')
param googleClientId = readEnvironmentVariable('GOOGLE_CLIENT_ID', '')
param aiServiceAudience = readEnvironmentVariable('AI_SERVICE_AUDIENCE', '')

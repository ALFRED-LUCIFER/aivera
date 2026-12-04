// AIV-P0-006: what GitHub Actions (id-credalent-cicd-<env>, OIDC) may do, and nothing more. Every assignment is scoped to
// one Credalent resource (the web and worker apps, the job, Credalent's own environment, Credalent's identities): never the resource group.
param env string
param brand string
param cicdPrincipalId string
param containerAppsEnvName string
@description('Whether the AI service (AIV-P2-068) is deployed.')
param aiService bool = false

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: containerAppsEnvName
}
resource web 'Microsoft.App/containerApps@2024-03-01' existing = {
  name: 'ca-${brand}-web-${env}'
}
resource worker 'Microsoft.App/containerApps@2024-03-01' existing = {
  name: 'ca-${brand}-worker-${env}'
}
resource migrateJob 'Microsoft.App/jobs@2024-03-01' existing = {
  name: 'job-${brand}-migrate-${env}'
}
resource appIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-${brand}-${env}'
}
resource relayIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-${brand}-relay-${env}'
}
resource cicdIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-${brand}-cicd-${env}'
}

var contributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b24988ac-6180-42a0-ab88-20f7382dd24c')

// Updating an app or job re-submits its environment and identities, which ARM checks as join and assign actions.
resource deployerRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, '${brand}-${env}-deployer')
  properties: {
    // Role names are unique across the tenant: the group keeps non-prod's apart from the old dev's and the pilot's.
    roleName: 'Credalent ${env} deployer (${resourceGroup().name})'
    description: 'Join the Credalent ${env} Container Apps environment and assign Credalent identities when deploying Credalent ${env}.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: [
          'Microsoft.App/managedEnvironments/read'
          'Microsoft.App/managedEnvironments/join/action'
          'Microsoft.ManagedIdentity/userAssignedIdentities/read'
          'Microsoft.ManagedIdentity/userAssignedIdentities/assign/action'
        ]
        notActions: []
      }
    ]
  }
}

resource onWeb 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(web.id, cicdPrincipalId, contributor)
  scope: web
  properties: { roleDefinitionId: contributor, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

resource onJob 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(migrateJob.id, cicdPrincipalId, contributor)
  scope: migrateJob
  properties: { roleDefinitionId: contributor, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

resource onEnvironment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(environment.id, cicdPrincipalId, deployerRole.id)
  scope: environment
  properties: { roleDefinitionId: deployerRole.id, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

resource onAppIdentity 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(appIdentity.id, cicdPrincipalId, deployerRole.id)
  scope: appIdentity
  properties: { roleDefinitionId: deployerRole.id, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

resource onCicdIdentity 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(cicdIdentity.id, cicdPrincipalId, deployerRole.id)
  scope: cicdIdentity
  properties: { roleDefinitionId: deployerRole.id, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

// AIV-P0-015: the worker app, which runs with the app and relay identities.
resource onWorker 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(worker.id, cicdPrincipalId, contributor)
  scope: worker
  properties: { roleDefinitionId: contributor, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

resource onRelayIdentity 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(relayIdentity.id, cicdPrincipalId, deployerRole.id)
  scope: relayIdentity
  properties: { roleDefinitionId: deployerRole.id, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

// AIV-P2-068: the AI service app, which runs with its own identity.
resource aiServiceApp 'Microsoft.App/containerApps@2024-03-01' existing = if (aiService) {
  name: 'ca-${brand}-ai-${env}'
}
resource aiServiceIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = if (aiService) {
  name: 'id-${brand}-ai-${env}'
}

resource onAiService 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (aiService) {
  name: guid(aiServiceApp.id, cicdPrincipalId, contributor)
  scope: aiServiceApp
  properties: { roleDefinitionId: contributor, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

resource onAiServiceIdentity 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (aiService) {
  name: guid(aiServiceIdentity.id, cicdPrincipalId, deployerRole.id)
  scope: aiServiceIdentity
  properties: { roleDefinitionId: deployerRole.id, principalId: cicdPrincipalId, principalType: 'ServicePrincipal' }
}

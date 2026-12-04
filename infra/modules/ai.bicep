// AIV-P0-034: the AI resource that @credalent/ai calls (ADR-006, ADR-011, ADR-017 point 4), in UAE North. Non-prod's is
// shared by dev and test (both deployments declare it identically, each adding its own identities' roles); the pilot's is
// its own (AIV-P1-096). Pay per token; no keys: the apps sign in with their managed identities.
param env string
@description('nonprod or pilot: the account is named after the group, not the environment.')
param group string
param brand string
param tags object
param appIdentityPrincipalId string
param aiEvalIdentityPrincipalId string
@description('The AI service\'s identity (AIV-P2-068); empty when the service is not deployed.')
param aiServiceIdentityPrincipalId string = ''

var location = 'uaenorth' // ADR-011: explicit, so a group created elsewhere cannot move the account.
// The subdomain must equal the name: @ai-sdk/azure builds <AZURE_OPENAI_RESOURCE_NAME>.openai.azure.com.
var name = 'ai-${brand}-${group}-${take(uniqueString(resourceGroup().id), 6)}'

resource account 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: name
  location: location
  tags: tags
  kind: 'AIServices'
  sku: { name: 'S0' }
  properties: {
    customSubDomainName: name // Entra sign-in needs a custom subdomain.
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
  }
}

// Capacity is thousands of tokens per minute and costs nothing on (Global) Standard: tokens are billed. A rubric draft
// reserves prompt + 4,000 output tokens against it. Quota on 19 Nov 2026: 200 (gpt-4.1-mini), 350 (embedding).
// shortcut: NoAutoUpgrade pins the model for evals; the deployment stops when Azure retires the version, recheck then.
// The content-filter policy is pinned so dev and the pilot refuse the same text (AIV-P1-136): dev reported
// Microsoft.DefaultV2 on 28 Nov 2026. Changing or relaxing it is an owner decision under ADR-006.
var contentFilterPolicy = 'Microsoft.DefaultV2'

resource gptMain 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: account
  name: 'gpt-main'
  // ADR-011: GlobalStandard may run inference outside UAE North, so dev only (synthetic data). The pilot asks for regional
  // Standard, in UAE North; until Azure offers this model there, its apply stops here (docs/runbooks/pilot-environment.md).
  sku: { name: env != 'pilot' ? 'GlobalStandard' : 'Standard', capacity: 100 }
  properties: {
    // gpt-5.6-luna was tried on 29 Nov 2026 and failed the live eval set (AGENTS.md 3.12): AiUnavailable on 6 of the
    // long parseCv and mapToCompetency cases, a draftRequest naming another person, 4 of 5 suggestQuestions judged off
    // the cited work. Its reasoning tokens need their own limits before another try (ADR-017).
    model: { format: 'OpenAI', name: 'gpt-4.1-mini', version: '2025-04-14' }
    versionUpgradeOption: 'NoAutoUpgrade'
    raiPolicyName: contentFilterPolicy
  }
}

resource embeddingMain 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: account
  name: 'embedding-main'
  sku: { name: 'Standard', capacity: 100 }
  properties: {
    model: { format: 'OpenAI', name: 'text-embedding-3-large', version: '1' }
    versionUpgradeOption: 'NoAutoUpgrade'
  }
  dependsOn: [gptMain] // Azure rejects concurrent deployment writes on one account.
}

// The eval harness's LLM judge, matcher and suggestion judge (task evals.judge), never a recruiter-facing answer: on
// gpt-4.1-mini the live judge passes answers built to fail: on 29 Nov 2026 it missed 4 of 16 judge cases
// (contradicted-limit, match-narrowed-skill, praise, summary-arjun-invented-work), so non-prod's judge stays gpt-4.1.
// It costs only when an eval runs (at most the sum of liveTaskTokenCap a run): limit the runs, not the judge.
// shortcut: the pilot must infer in UAE North, where gpt-4.1 has no regional Standard yet, so its judge is gpt-4.1-mini;
// move the pilot to gpt-4.1 when UAE North offers it on Standard.
resource gptJudge 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: account
  name: 'gpt-judge'
  sku: { name: env != 'pilot' ? 'GlobalStandard' : 'Standard', capacity: 50 }
  properties: {
    model: { format: 'OpenAI', name: env != 'pilot' ? 'gpt-4.1' : 'gpt-4.1-mini', version: '2025-04-14' }
    versionUpgradeOption: 'NoAutoUpgrade'
    raiPolicyName: contentFilterPolicy
  }
  dependsOn: [embeddingMain] // Azure rejects concurrent deployment writes on one account.
}

// Cognitive Services OpenAI User: call deployments, nothing else. Scoped to this account only.
var openAiUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd')

resource appCanCall 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: account
  name: guid(account.id, appIdentityPrincipalId, openAiUser)
  properties: {
    roleDefinitionId: openAiUser
    principalId: appIdentityPrincipalId
    principalType: 'ServicePrincipal'
  }
}

// Cognitive Services User, for Document Intelligence on this same account (AIV-P1-135): the worker reads CVs and
// documents with prebuilt-layout, which the OpenAI role's data actions do not cover. Scoped to this account only. It is
// a superset of the OpenAI role above, which stays so that narrowing this one later takes nothing away.
// shortcut: the built-in role grants every Cognitive Services data action on the account plus listKeys (unusable while
// local auth is off), and the web app shares the identity; narrow to a custom role with the FormRecognizer data
// actions when a security review asks for it (#606, "Not in this ticket").
var cognitiveServicesUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'a97b65f3-24c7-4388-baec-2e87135dc908')

resource appCanReadDocuments 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: account
  name: guid(account.id, appIdentityPrincipalId, cognitiveServicesUser)
  properties: {
    roleDefinitionId: cognitiveServicesUser
    principalId: appIdentityPrincipalId
    principalType: 'ServicePrincipal'
  }
}

// The eval harness's live run (AIV-P0-029), with the same role: call deployments, nothing else. Dev only (foundation.bicep).
resource evalCanCall 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(aiEvalIdentityPrincipalId)) {
  scope: account
  name: guid(account.id, aiEvalIdentityPrincipalId, openAiUser)
  properties: {
    roleDefinitionId: openAiUser
    principalId: aiEvalIdentityPrincipalId
    principalType: 'ServicePrincipal'
  }
}

// The AI service (AIV-P2-068, ADR-015), with the same role: call deployments, nothing else.
resource aiServiceCanCall 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(aiServiceIdentityPrincipalId)) {
  scope: account
  name: guid(account.id, aiServiceIdentityPrincipalId, openAiUser)
  properties: {
    roleDefinitionId: openAiUser
    principalId: aiServiceIdentityPrincipalId
    principalType: 'ServicePrincipal'
  }
}

output resourceName string = account.name

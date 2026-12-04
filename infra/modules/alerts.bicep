// AIV-P0-018, AIV-P1-124: the alerts, the availability test and the budget, routed to one action group per resource
// group: non-prod (dev and test, synthetic data) at severity 3 to the team, the pilot at severity 1-2 to the owner.
// What the group shares (the action group, the database, Log Analytics, the budget) is named after the group and
// declared identically by both non-prod deployments; the rest is per environment. Each alert's runbook:
// docs/runbooks/monitoring.md.
// shortcut: production routing and on-call with AIV-P5-010
param env string
param brand string
param location string
param tags object
param appInsightsId string
@description('Where the alerts go: the team\'s address in non-prod, the owner\'s in the pilot. Never a candidate\'s.')
param alertEmail string
@description('Service Bus namespace whose dead-letter queues are watched (AIV-P0-015).')
param serviceBusNamespaceId string
param logAnalyticsName string
param postgresServerName string
@description('The server\'s size: its CPU-credit ceiling sets the credits alert.')
param postgresSku string
param maxConnections int
@description('Log Analytics daily cap in GB, as a decimal string.')
param dailyCapGb string
@description('The web app\'s host name, which the availability test calls.')
param webFqdn string
@description('Monthly budget for the resource group, in USD (ADR-017).')
param budgetAmount int
@description('AI cost in one UTC day, in USD, above which the AI cost alert fires (AIV-P1-125).')
param aiDailyCostUsd int

var nonprod = env != 'pilot'
var group = nonprod ? 'nonprod' : env
var sharedTags = union(tags, { env: group })
// Non-prod holds synthetic data only: everything there is severity 3 (AIV-P1-124 point 7).
var severity = { '1': nonprod ? 3 : 1, '2': nonprod ? 3 : 2 }

resource team 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: 'ag-${brand}-${group}'
  location: 'global'
  tags: sharedTags
  properties: {
    groupShortName: '${take(brand, 6)}-${nonprod ? 'np' : env}'
    enabled: true
    emailReceivers: [{ name: 'team', emailAddress: alertEmail, useCommonAlertSchema: true }]
  }
}

// Log search alerts: a rate needs a query, and the cheapest metric alert cannot divide one count by another. Their KQL
// lives in infra/monitoring/alerts.json, checked by infra/scripts/monitoring.test.mjs: every count is sum(itemCount),
// so a rate stays right under sampling. About $1.50 a month at 5 minutes, $0.50 at 15 minutes.
// The AI quality alerts (AIV-P1-125) name the task, prompt version or queue they fire for: those are dimensions.
var logAlerts = concat(loadJsonContent('../monitoring/alerts.json'), loadJsonContent('../monitoring/alerts-ai-quality.json'))
var scopes = {
  appInsights: { id: appInsightsId, suffix: env }
  workspace: { id: resourceId('Microsoft.OperationalInsights/workspaces', logAnalyticsName), suffix: group }
}

resource rules 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = [
  for alert in logAlerts: {
    name: 'alert-${brand}-${alert.key}-${scopes[alert.scope].suffix}'
    location: location
    tags: alert.scope == 'appInsights' ? tags : sharedTags
    properties: {
      displayName: 'alert-${brand}-${alert.key}-${scopes[alert.scope].suffix}'
      description: alert.description
      severity: severity[string(alert.severity)]
      enabled: true
      scopes: [scopes[alert.scope].id]
      evaluationFrequency: alert.frequency
      windowSize: alert.window
      criteria: {
        allOf: [
          {
            query: replace(replace(alert.query, '{dailyCapGb}', dailyCapGb), '{aiDailyCostUsd}', string(aiDailyCostUsd))
            timeAggregation: 'Maximum'
            metricMeasureColumn: alert.measure
            dimensions: map(alert.?dimensions ?? [], dimension => { name: dimension, operator: 'Include', values: ['*'] })
            operator: alert.operator
            threshold: alert.threshold
            failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
          }
        ]
      }
      autoMitigate: true
      actions: { actionGroups: [team.id] }
    }
  }
]

// AIV-P0-015: any message in a queue's dead-letter queue, from the platform metric (it also counts TTL expiry, which the
// worker's own `credalent.worker.dead_lettered` counter cannot see). One rule, split per queue; about $0.10 a month each.
// The metric counts messages sitting in the dead-letter queue, so it stays fired until someone drains it. Nothing
// consumes `candidates` yet, so it fires 14 days after the first PersonCreated.v1 (shortcut in apps/backend/worker/src/main.ts).
resource deadLetters 'Microsoft.Insights/metricAlerts@2018-03-01' = {
  name: 'alert-${brand}-dead-letters-${env}'
  location: 'global'
  tags: tags
  properties: {
    description: 'Dead-letter count above 0 in a Service Bus queue'
    severity: severity['2']
    enabled: true
    scopes: [serviceBusNamespaceId]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          criterionType: 'StaticThresholdCriterion'
          name: 'dead-letters'
          metricNamespace: 'Microsoft.ServiceBus/namespaces'
          metricName: 'DeadletteredMessages'
          dimensions: [{ name: 'EntityName', operator: 'Include', values: ['*'] }]
          timeAggregation: 'Maximum'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    autoMitigate: true
    actions: [{ actionGroupId: team.id }]
  }
}

// A standard availability test on /api/ready: a plain GET with no sign-in, token or candidate value, expecting 200
// within 30 s. No probe location is in the UAE; the request carries nothing and its results are stored in UAE North.
// About $0.000645 a run: non-prod one location every 15 minutes (about $1.90 a month each), the pilot three locations
// every 5 minutes (about $17 a month), alerting when two of the three fail.
var availability = nonprod
  ? { frequency: 900, window: 'PT15M', failedLocations: 1, locations: ['emea-nl-ams-azr'] }
  : { frequency: 300, window: 'PT5M', failedLocations: 2, locations: ['emea-nl-ams-azr', 'emea-gb-db3-azr', 'apac-sg-sin-azr'] }

resource readyTest 'Microsoft.Insights/webtests@2022-06-15' = {
  name: 'avail-${brand}-web-${env}'
  location: location
  // The link Application Insights lists its availability tests by.
  tags: union(tags, { 'hidden-link:${appInsightsId}': 'Resource' })
  kind: 'standard'
  properties: {
    SyntheticMonitorId: 'avail-${brand}-web-${env}'
    Name: 'avail-${brand}-web-${env}'
    Kind: 'standard'
    Enabled: true
    Frequency: availability.frequency
    Timeout: 30
    RetryEnabled: true
    Locations: [for id in availability.locations: { Id: id }]
    Request: { RequestUrl: 'https://${webFqdn}/api/ready', HttpVerb: 'GET', ParseDependentRequests: false }
    ValidationRules: { ExpectedHttpStatusCode: 200, SSLCheck: false }
  }
}

resource readyTestAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = {
  name: 'alert-${brand}-availability-${env}'
  location: 'global'
  tags: tags
  properties: {
    description: 'The availability test on /api/ready failed from ${availability.failedLocations} or more locations'
    severity: severity['1']
    enabled: true
    scopes: [readyTest.id, appInsightsId]
    evaluationFrequency: 'PT1M'
    windowSize: availability.window
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.WebtestLocationAvailabilityCriteria'
      webTestId: readyTest.id
      componentId: appInsightsId
      failedLocationCount: availability.failedLocations
    }
    autoMitigate: true
    actions: [{ actionGroupId: team.id }]
  }
}

// The group's PostgreSQL server: platform metrics, about $0.10 a month each. A Burstable server's credit ceiling is its
// size's maximum banked credits (Azure B-series sizes); a size not listed (General Purpose has no credits) gets no
// credits alert.
var maxCredits = { Standard_B1ms: 288, Standard_B2s: 576, Standard_B2ms: 864, Standard_B2ats_v2: 576 }
var databaseAlerts = concat([
  { key: 'cpu', description: 'PostgreSQL CPU above 80% for 15 minutes', metric: 'cpu_percent', aggregation: 'Average', operator: 'GreaterThan', threshold: 80, window: 'PT15M' }
  { key: 'storage', description: 'PostgreSQL storage above 80%', metric: 'storage_percent', aggregation: 'Maximum', operator: 'GreaterThan', threshold: 80, window: 'PT15M' }
  { key: 'connections', description: 'PostgreSQL active connections above 80% of max_connections (${maxConnections})', metric: 'active_connections', aggregation: 'Maximum', operator: 'GreaterThan', threshold: maxConnections * 80 / 100, window: 'PT5M' }
  { key: 'failed', description: 'More than 10 failed PostgreSQL connections in 5 minutes', metric: 'connections_failed', aggregation: 'Total', operator: 'GreaterThan', threshold: 10, window: 'PT5M' }
], contains(maxCredits, postgresSku) ? [
  { key: 'credits', description: 'PostgreSQL CPU credits remaining below 20%', metric: 'cpu_credits_remaining', aggregation: 'Minimum', operator: 'LessThan', threshold: (maxCredits[?postgresSku] ?? 0) * 20 / 100, window: 'PT15M' }
] : [])

resource database 'Microsoft.Insights/metricAlerts@2018-03-01' = [
  for alert in databaseAlerts: {
    name: 'alert-${brand}-psql-${alert.key}-${group}'
    location: 'global'
    tags: sharedTags
    properties: {
      description: alert.description
      severity: severity['2']
      enabled: true
      scopes: [resourceId('Microsoft.DBforPostgreSQL/flexibleServers', postgresServerName)]
      evaluationFrequency: 'PT5M'
      windowSize: alert.window
      criteria: {
        'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
        allOf: [
          {
            criterionType: 'StaticThresholdCriterion'
            name: alert.key
            metricNamespace: 'Microsoft.DBforPostgreSQL/flexibleServers'
            metricName: alert.metric
            timeAggregation: alert.aggregation
            operator: alert.operator
            threshold: alert.threshold
          }
        ]
      }
      autoMitigate: true
      actions: [{ actionGroupId: team.id }]
    }
  }
]

// The group's budget (ADR-017): at 80% and 100% spent and at a forecast over 100%. Budgets start on a month's first
// day; a fixed date keeps every re-apply a no-op.
resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'budget-${brand}-${group}'
  properties: {
    category: 'Cost'
    amount: budgetAmount
    timeGrain: 'Monthly'
    timePeriod: { startDate: '2026-11-01' }
    notifications: {
      actual80: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 80, thresholdType: 'Actual', contactEmails: [], contactGroups: [team.id] }
      actual100: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 100, thresholdType: 'Actual', contactEmails: [], contactGroups: [team.id] }
      forecast100: { enabled: true, operator: 'GreaterThan', threshold: 100, thresholdType: 'Forecasted', contactEmails: [], contactGroups: [team.id] }
    }
  }
}

output budgetId string = budget.id

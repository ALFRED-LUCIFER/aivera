// An Azure Monitor workbook built from a list of tiles (AIV-P1-124): a KQL query, platform metrics, or the budget's
// spend. The tiles live in infra/monitoring/*.json, where infra/scripts/monitoring.test.mjs checks that each says
// "observed" and shows counts, rates, latencies or percentages only, never a candidate value or free text.
param displayName string
param location string
param tags object
@description('Tiles: { title, source, kql, visualization?, hours? }, { title, source, metrics, aggregation, splitBy? } or { title, source: "budget" }.')
param tiles array
@description('Resource id of each tile source: appInsights, workspace, postgres, serviceBus and budget.')
param sources object
@description('Placeholders replaced in every query: { dailyCapGb: "0.15" } turns {dailyCapGb} into 0.15.')
param tokens object = {}

var resourceTypes = {
  appInsights: 'microsoft.insights/components'
  workspace: 'microsoft.operationalinsights/workspaces'
  postgres: 'microsoft.dbforpostgresql/flexibleservers'
  serviceBus: 'microsoft.servicebus/namespaces'
}
// The workbook metrics item's aggregation codes.
var aggregations = { Total: 1, Minimum: 2, Maximum: 3, Average: 4 }
var hour = 3600000

var notebookItems = map(range(0, length(tiles)), i => tiles[i].source == 'budget'
  ? {
      type: 3
      name: 'tile-${i}'
      content: {
        version: 'KqlItem/1.0'
        title: tiles[i].title
        // An ARM read of the budget: its amount, this month's actual spend and the forecast.
        queryType: 12
        query: string({
          version: 'ARMEndpoint/1.0'
          method: 'GET'
          path: sources.budget
          urlParams: [{ key: 'api-version', value: '2023-11-01' }]
          headers: []
          batchDisabled: false
          transformers: [
            {
              type: 'jsonpath'
              settings: {
                columns: [
                  { path: '$.properties.amount', columnid: 'budget_usd' }
                  { path: '$.properties.currentSpend.amount', columnid: 'spent_usd' }
                  { path: '$.properties.forecastSpend.amount', columnid: 'forecast_usd' }
                ]
              }
            }
          ]
        })
        size: 4
        visualization: 'table'
      }
    }
  : contains(tiles[i], 'metrics')
      ? {
          type: 10
          name: 'tile-${i}'
          content: {
            version: 'MetricsItem/2.0'
            title: tiles[i].title
            size: 0
            chartType: 2
            resourceType: resourceTypes[tiles[i].source]
            metricScope: 0
            resourceIds: [sources[tiles[i].source]]
            timeContext: { durationMs: 24 * hour }
            metrics: map(tiles[i].metrics, metric => {
              namespace: resourceTypes[tiles[i].source]
              metric: '${resourceTypes[tiles[i].source]}--${metric}'
              aggregation: aggregations[tiles[i].aggregation]
              splitBy: tiles[i].?splitBy
            })
          }
        }
      : {
          type: 3
          name: 'tile-${i}'
          content: {
            version: 'KqlItem/1.0'
            title: tiles[i].title
            query: reduce(items(tokens), tiles[i].kql, (query, token) => replace(query, '{${token.key}}', token.value))
            queryType: 0
            resourceType: resourceTypes[tiles[i].source]
            crossComponentResources: [sources[tiles[i].source]]
            timeContext: { durationMs: (tiles[i].?hours ?? 24) * hour }
            size: 0
            visualization: tiles[i].?visualization ?? 'table'
          }
        })

resource workbook 'Microsoft.Insights/workbooks@2023-06-01' = {
  name: guid(resourceGroup().id, displayName)
  location: location
  tags: tags
  kind: 'shared'
  properties: {
    displayName: displayName
    category: 'workbook'
    sourceId: sources.appInsights
    serializedData: string({ version: 'Notebook/1.0', items: notebookItems, isLocked: false })
  }
}

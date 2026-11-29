// The group's external Container Apps environment (workload profiles, Consumption only) on its subnet of the group's VNet
// (modules/network.bicep), which reaches the PostgreSQL server privately. Dev and test share it (ADR-017): the platform
// adds a load balancer and an IP to every VNet-integrated environment, about $22 a month each. Both deployments declare
// it identically; each environment's apps, identities and access stay its own.
param location string
param tags object
param brand string
@description('nonprod or pilot: the environment is named after the group.')
param group string
param vnetName string
param logAnalyticsName string

var subnetName = 'snet-${brand}-${group}'

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: logAnalyticsName
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${brand}-${group}'
  location: location
  tags: tags
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: resourceId('Microsoft.Network/virtualNetworks/subnets', vnetName, subnetName)
      internal: false
    }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

output environmentName string = environment.name

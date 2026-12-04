// What a resource group's environments share (ADR-017): Log Analytics, a VNet and a PostgreSQL server with private access
// only. Non-prod's serves dev and test; the pilot's (AIV-P1-096, real candidate data) serves the pilot alone. Every
// deployment in the group declares it identically, and every subnet is inline, so no apply removes another's subnet.
param location string
param tags object
param brand string
@description('nonprod or pilot: the name of what the group shares.')
param group string
param logAnalyticsName string
param vnetName string
@description('The VNet address space, a /16: the Container Apps /27 at its start, then PostgreSQL\'s /28 at x.x.1.0.')
param vnetPrefix string
param postgresServerName string
param postgresSku string
param backupRetentionDays int
@description('Log Analytics daily cap in GB, as a decimal string (main.bicep).')
param dailyCapGb string
@description('The server\'s max_connections (main.bicep); the connections alert fires at 80% of it.')
param serverMaxConnections int

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logAnalyticsName
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    // Non-prod stays inside the free 5 GB a month (ADR-017 point 7); the pilot's 1 GB bounds the bill (AIV-P1-124).
    // alerts.bicep warns at 80% of it.
    // shortcut: once a day's cap is reached, the group's logs and the log alerts go quiet until the
    // workspace's daily reset hour (its own, not necessarily midnight UTC); metric alerts keep working; raise the cap if that happens on a working day.
    workspaceCapping: { dailyQuotaGb: json(dailyCapGb) }
  }
}

resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: vnetName
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [vnetPrefix] }
    // The group's one Container Apps environment (dev and test share it: each VNet-integrated environment brings its own
    // load balancer and IP, about $22 a month) on a /27, the workload-profiles minimum; PostgreSQL's /28 at x.x.1.0.
    subnets: [
      {
        name: 'snet-${brand}-${group}'
        properties: {
          addressPrefix: cidrSubnet(vnetPrefix, 27, 0)
          privateEndpointNetworkPolicies: 'Disabled'
          delegations: [{ name: 'containerapps', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'snet-${brand}-${group}-psql'
        properties: {
          addressPrefix: cidrSubnet(vnetPrefix, 28, 16)
          delegations: [
            { name: 'postgres', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } }
          ]
        }
      }
    ]
  }
}

// A VNet-integrated server resolves through a private zone whose name ends in .postgres.database.azure.com.
resource dnsZone 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${postgresServerName}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags

  resource link 'virtualNetworkLinks' = {
    name: vnetName
    location: 'global'
    tags: tags
    properties: { virtualNetwork: { id: vnet.id }, registrationEnabled: false }
  }
}

resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresServerName
  location: location
  tags: tags
  sku: { name: postgresSku, tier: 'Burstable' }
  properties: {
    version: '17' // ADR-001
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    // Backups stay in region: geo-redundant backup would copy them to the paired region (AGENTS.md 1.10).
    backup: { backupRetentionDays: backupRetentionDays, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    // A server in a delegated subnet has no public endpoint at all (publicNetworkAccess is not set: Azure derives it).
    network: {
      delegatedSubnetResourceId: resourceId('Microsoft.Network/virtualNetworks/subnets', vnet.name, 'snet-${brand}-${group}-psql')
      privateDnsZoneArmResourceId: dnsZone.id
    }
    // Entra sign-in only: each environment's login roles map to its managed identities (infra/sql/bootstrap-roles.sql).
    // The owner adds themselves as Entra admin after the first apply (infra/README.md).
    authConfig: { activeDirectoryAuth: 'Enabled', passwordAuth: 'Disabled', tenantId: tenant().tenantId }
  }
  dependsOn: [dnsZone::link]
}

// The burstable default is 25 connections, 15 of them reserved for Azure, which leaves dev and test 5 each; 70 leaves
// them 27 each: 23 for the app's pools (10 per web replica, 12 in the worker), 2 relay, 2 migrator
// (infra/scripts/bootstrap-db.sh splits it). A static parameter: it applies after a server restart.
resource maxConnections 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: server
  name: 'max_connections'
  properties: { value: string(serverMaxConnections), source: 'user-override' }
  dependsOn: [extensions] // one parameter write at a time on a server
}

// pgvector for the search schema (AIV-P0-030); the bootstrap creates it as an Entra admin.
resource extensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: server
  name: 'azure.extensions'
  properties: { value: 'VECTOR', source: 'user-override' }
}

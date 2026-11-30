// =============================================================================
// AbLab GPU endpoint - single NC_A100_v4 VM serving
// huihui-ai/Huihui-Qwen3.8-27B-abliterated via vLLM behind a FastAPI gateway
// and Caddy HTTPS. See infra/deploy.md for usage and docs/gpu-endpoint.md for
// architecture.
//
// No secrets in this file: the SSH public key arrives as a parameter and the
// gateway bearer token is generated on the VM at first boot (cloud-init).
// =============================================================================

targetScope = 'resourceGroup'

@description('Name of the GPU VM (also prefixes its network resources).')
param vmName string = 'ablab-gpu-vm'

@description('Admin username for SSH (key auth only; password auth is disabled by cloud-init).')
param adminUsername string = 'azureuser'

@description('SSH public key (ssh-ed25519 or ssh-rsa). A public key is not a secret, but pass it as a parameter so it never lives in source control history.')
param sshPublicKey string

@description('CIDR allowed to reach SSH (tcp/22). REQUIRED: use your own IP, e.g. "203.0.113.10/32". There is deliberately no default - do not open 22 to the world.')
param allowedSshCidr string

@description('Azure region. Defaults to the resource group location. Must have NCadsA100v4 quota - check: az vm list-usage -l <region> --query "[?contains(name.value, \'NCadsA100v4\')]"')
param location string = resourceGroup().location

@description('''VM size. Default Standard_NC24ads_A100_v4 = 1x A100 80GB, which is the minimum
for the BF16 27B checkpoint (~54GB weights + KV cache + CUDA overhead).
NC6s_v4 / NC12s_v4 / NC24s_v4 (V100 16GB) and NCas_v4 (A10 24GB) are NOT big
enough for BF16; they can only run the AWQ 4-bit variant (~15GB) - see
docs/gpu-endpoint.md and the drop-in comment in cloud-init vllm.service.''')
@allowed([
  'Standard_NC24ads_A100_v4'  // 1x A100 80GB, 24 vCPU, 220GB RAM
  'Standard_NC48ads_A100_v4'  // 2x A100 80GB
  'Standard_NC96ads_A100_v4'  // 4x A100 80GB
])
param vmSize string = 'Standard_NC24ads_A100_v4'

@description('Premium SSD OS disk size in GB. 256GB minimum: the BF16 checkpoint is ~54GB, plus the vLLM image and HF cache.')
param osDiskSizeGB int = 256

@description('Resource tags.')
param tags object = {
  project: 'ablab'
  role: 'gpu-endpoint'
  model: 'huihui-ai/Huihui-Qwen3.8-27B-abliterated'
}

var vnetName = '${vmName}-vnet'
var subnetName = 'default'
var nsgName = '${vmName}-nsg'
var pipName = '${vmName}-pip'
var nicName = '${vmName}-nic'
var identityName = '${vmName}-id'

// First-boot bootstrap (driver, Docker, vLLM, gateway, Caddy).
// ~34KB base64, well under the 64KB customData limit.
var customData = loadFileAsBase64('gpu-vm/cloud-init.yaml')

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: identityName
  location: location
  tags: tags
}

resource nsg 'Microsoft.Network/networkSecurityGroups@2023-11-01' = {
  name: nsgName
  location: location
  tags: tags
  properties: {
    securityRules: [
      {
        name: 'Allow-SSH-Restricted'
        properties: {
          priority: 1000
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: allowedSshCidr
          sourcePortRange: '*'
          destinationPortRange: '22'
          destinationAddressPrefix: '*'
        }
      }
      {
        // The HTTPS endpoint must be reachable by MAF clients; restrict the
        // source here if you know their egress IPs.
        name: 'Allow-HTTPS'
        properties: {
          priority: 1010
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: '*'
          sourcePortRange: '*'
          destinationPortRange: '443'
          destinationAddressPrefix: '*'
        }
      }
      // Everything else inbound: denied by default (Azure implicit deny).
    ]
  }
}

resource vnet 'Microsoft.Network/virtualNetworks@2023-11-01' = {
  name: vnetName
  location: location
  tags: tags
  properties: {
    addressSpace: {
      addressPrefixes: ['10.10.0.0/16']
    }
    subnets: [
      {
        name: subnetName
        properties: {
          addressPrefix: '10.10.1.0/24'
          networkSecurityGroup: {
            id: nsg.id
          }
        }
      }
    ]
  }
}

resource publicIp 'Microsoft.Network/publicIPAddresses@2023-11-01' = {
  name: pipName
  location: location
  tags: tags
  sku: {
    name: 'Standard'
  }
  properties: {
    publicIPAllocationMethod: 'Static'
  }
}

resource nic 'Microsoft.Network/networkInterfaces@2023-11-01' = {
  name: nicName
  location: location
  tags: tags
  properties: {
    enableAcceleratedNetworking: true
    ipConfigurations: [
      {
        name: 'ipconfig1'
        properties: {
          privateIPAllocationMethod: 'Dynamic'
          subnet: {
            id: vnet.properties.subnets[0].id
          }
          publicIPAddress: {
            id: publicIp.id
          }
        }
      }
    ]
  }
}

resource vm 'Microsoft.Compute/virtualMachines@2024-03-01' = {
  name: vmName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${identity.id}': {}
    }
  }
  properties: {
    hardwareProfile: {
      vmSize: vmSize
    }
    osProfile: {
      computerName: vmName
      adminUsername: adminUsername
      customData: customData
      linuxConfiguration: {
        disablePasswordAuthentication: true
        ssh: {
          publicKeys: [
            {
              path: '/home/${adminUsername}/.ssh/authorized_keys'
              keyData: sshPublicKey
            }
          ]
        }
      }
    }
    storageProfile: {
      imageReference: {
        publisher: 'Canonical'
        offer: 'ubuntu-24_04-lts'
        sku: 'server'
        version: 'latest'
      }
      osDisk: {
        createOption: 'FromImage'
        diskSizeGB: osDiskSizeGB
        managedDisk: {
          storageAccountType: 'Premium_LRS'
        }
      }
    }
    networkProfile: {
      networkInterfaces: [
        {
          id: nic.id
        }
      ]
    }
  }
}

output publicIp string = publicIp.properties.ipAddress
output sshCommand string = 'ssh ${adminUsername}@${publicIp.properties.ipAddress}'
@description('Value to export as ABLAB_ABLITERATED_BASE_URL for MAF OpenAIChatClient.')
output ablabAbliteratedBaseUrl string = 'https://${publicIp.properties.ipAddress}/v1'
output gatewayTokenHint string = 'SSH in, then: sudo cat /etc/ablab/gateway.env  (use as ABLAB_ABLITERATED_API_KEY)'
output managedIdentityPrincipalId string = identity.properties.principalId

import type { GraphQLClient } from "graphql-request"
import { createRailwayClient } from "./client"

interface DeploymentStatus {
  id: string
  status: string
  serviceId: string
}

interface ServiceInfo {
  id: string
  name: string
  projectId?: string
  createdAt?: string
  updatedAt?: string
  deployments: {
    edges: Array<{
      node: {
        id: string
        status: string
        createdAt?: string
        updatedAt?: string
        url?: string | null
        environmentId?: string
      }
    }>
  }
}

export class RailwayServiceManager {
  private client: GraphQLClient
  private projectId: string
  private controlPlaneServiceId: string

  constructor() {
    this.client = createRailwayClient()

    const projectId = process.env.RAILWAY_PROJECT_ID
    const serviceId = process.env.RAILWAY_SERVICE_ID

    if (!projectId) {
      throw new Error("RAILWAY_PROJECT_ID environment variable is required")
    }

    if (!serviceId) {
      throw new Error("RAILWAY_SERVICE_ID environment variable is required (for suicide prevention)")
    }

    this.projectId = projectId
    this.controlPlaneServiceId = serviceId
  }

  /**
   * SUICIDE PREVENTION: Check if target service is the control plane itself
   */
  private preventSuicide(serviceId: string, operation: string): void {
    if (serviceId === this.controlPlaneServiceId) {
      throw new Error(
        `SUICIDE PREVENTION: Cannot ${operation} the control plane service (${serviceId}). ` +
          `This would kill the management system itself.`,
      )
    }
  }

  /**
   * Create a new service in the project
   */
  async createService(name: string, projectId = this.projectId, image?: string, environmentId?: string): Promise<string> {
    console.log(`[v0] Creating service ${name}${image ? ` with image ${image}` : ''}`)
    
    // Always create service without source first
    const input: { projectId: string; name: string } = {
      projectId,
      name,
    }

    const mutation = `
      mutation ServiceCreate($input: ServiceCreateInput!) {
        serviceCreate(input: $input) {
          id
        }
      }
    `
    try {
      const response = await this.client.request<{ serviceCreate: { id: string } }>(mutation, {
        input,
      })
      const serviceId = response.serviceCreate.id
      console.log(`[v0] Created service ${name} (ID: ${serviceId})`)

      // If image is provided and environmentId is available, connect the image source
      if (image && environmentId) {
        try {
          await this.connectImageSource(serviceId, image, environmentId)
          console.log(`[v0] Connected image ${image} to service ${name}`)
        } catch (connectError) {
          console.warn(`[v0] Failed to connect image to newly created service, will retry during deploy:`, connectError)
          // Don't throw - we can connect it later during deploy
        }
      }

      return serviceId
    } catch (error) {
      console.error(`[v0] Failed to create service ${name}:`, error)
      throw error
    }
  }

  /**
   * Upsert environment variables for a service
   */
  async upsertVariables(
    serviceId: string,
    environmentId: string,
    variables: Record<string, string>,
  ): Promise<void> {
    if (Object.keys(variables).length === 0) return

    console.log(`[v0] Upserting variables for service ${serviceId}`)
    const mutation = `
      mutation VariableCollectionUpsert($serviceId: String!, $environmentId: String!, $variables: [VariableUpsertInput!]!) {
        variableCollectionUpsert(input: { serviceId: $serviceId, environmentId: $environmentId, variables: $variables })
      }
    `

    const variableInputs = Object.entries(variables).map(([name, value]) => ({
      name,
      value,
    }))

    try {
      await this.client.request(mutation, {
        serviceId,
        environmentId,
        variables: variableInputs,
      })
      console.log(`[v0] Variables upserted for service ${serviceId}`)
    } catch (error) {
      console.error(`[v0] Failed to upsert variables for service ${serviceId}:`, error)
      throw error
    }
  }

  /**
   * Connect a Docker image source to an existing service
   */
  async connectImageSource(serviceId: string, image: string, environmentId: string): Promise<void> {
    console.log(`[v0] Connecting image ${image} to service ${serviceId}`)
    
    const connectMutation = `
      mutation ServiceConnect($serviceId: String!, $environmentId: String!, $input: ServiceConnectInput!) {
        serviceConnect(serviceId: $serviceId, environmentId: $environmentId, input: $input) {
          id
        }
      }
    `

    try {
      await this.client.request(connectMutation, {
        serviceId,
        environmentId,
        input: {
          type: "IMAGE",
          image,
        },
      })
      console.log(`[v0] Image ${image} connected to service ${serviceId}`)
    } catch (error) {
      console.error(`[v0] Failed to connect image to service ${serviceId}:`, error)
      throw error
    }
  }

  /**
   * Deploy a service from a specific image
   */
  async deployService(serviceId: string, image: string, environmentId: string): Promise<void> {
    console.log(`[v0] Deploying service ${serviceId} with image ${image}`)
    
    try {
      // First, try to connect the image source if not already connected
      try {
        await this.connectImageSource(serviceId, image, environmentId)
      } catch (connectError) {
        // If connection fails, try updating the service instance instead
        // This handles the case where the source might already be connected but needs updating
        console.log(`[v0] Connect failed, trying service instance update:`, connectError)
        const updateMutation = `
          mutation ServiceInstanceUpdate($serviceId: String!, $environmentId: String!, $input: ServiceInstanceUpdateInput!) {
            serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input) {
              id
            }
          }
        `
        try {
          await this.client.request(updateMutation, {
            serviceId,
            environmentId,
            input: {
              source: {
                type: "IMAGE",
                image,
              },
            },
          })
          console.log(`[v0] Service ${serviceId} image updated to ${image}`)
        } catch (updateError) {
          // If both fail, log but continue - the image might already be connected
          console.warn(`[v0] Could not update image source, proceeding with deploy:`, updateError)
        }
      }

      // Step 2: Deploy the service
      const deployMutation = `
        mutation ServiceInstanceDeploy($serviceId: String!, $environmentId: String!) {
          serviceInstanceDeploy(serviceId: $serviceId, environmentId: $environmentId)
        }
      `

      await this.client.request(deployMutation, { serviceId, environmentId })
      console.log(`[v0] Service ${serviceId} deploy initiated with image ${image}`)
    } catch (error) {
      console.error(`[v0] Failed to deploy service ${serviceId}:`, error)
      throw error
    }
  }

  /**
   * Start a service by redeploying it (for existing services)
   */
  async startService(serviceId: string): Promise<void> {
    console.log(`[v0] Starting service ${serviceId}`)

    const mutation = `
      mutation ServiceInstanceRedeploy($serviceId: String!) {
        serviceInstanceRedeploy(serviceId: $serviceId)
      }
    `

    try {
      await this.client.request(mutation, { serviceId })
      console.log(`[v0] Service ${serviceId} redeploy initiated`)
    } catch (error) {
      console.error(`[v0] Failed to start service ${serviceId}:`, error)
      throw error
    }
  }

  /**
   * Stop a service by removing its active deployment
   */
  async stopService(serviceId: string, deploymentId: string): Promise<void> {
    console.log(`[v0] Stopping service ${serviceId} (deployment: ${deploymentId})`)

    // CRITICAL: Prevent control plane suicide
    this.preventSuicide(serviceId, "stop")

    const mutation = `
      mutation DeploymentRemove($id: String!) {
        deploymentRemove(id: $id)
      }
    `

    try {
      await this.client.request(mutation, { id: deploymentId })
      console.log(`[v0] Service ${serviceId} stopped successfully`)
    } catch (error) {
      console.error(`[v0] Failed to stop service ${serviceId}:`, error)
      throw error
    }
  }

  /**
   * Remove an active deployment but keep the service shell
   */
  async removeDeployment(serviceId: string, deploymentId: string): Promise<void> {
    console.log(`[v0] Removing deployment ${deploymentId} for service ${serviceId}`)
    this.preventSuicide(serviceId, "remove")

    const mutation = `
      mutation DeploymentRemove($id: String!) {
        deploymentRemove(id: $id)
      }
    `

    try {
      await this.client.request(mutation, { id: deploymentId })
      console.log(`[v0] Deployment ${deploymentId} removed`)
    } catch (error) {
      console.error(`[v0] Failed to remove deployment ${deploymentId}:`, error)
      throw error
    }
  }

  /**
   * Get current deployment status for a service
   */
  async getServiceStatus(serviceId: string): Promise<DeploymentStatus | null> {
    const query = `
      query GetService($serviceId: String!) {
        service(id: $serviceId) {
          id
          name
          deployments(first: 1) {
            edges {
              node {
                id
                status
              }
            }
          }
        }
      }
    `

    try {
      const response = await this.client.request<{ service: ServiceInfo }>(query, { serviceId })

      if (!response.service.deployments.edges.length) {
        return null
      }

      const deployment = response.service.deployments.edges[0].node

      return {
        id: deployment.id,
        status: deployment.status,
        serviceId: response.service.id,
      }
    } catch (error) {
      console.error(`[v0] Failed to get service status for ${serviceId}:`, error)
      return null
    }
  }

  /**
   * Sync all services from Railway project
   */
  async syncAllServices(): Promise<ServiceInfo[]> {
    const query = `
      query GetProjectServices($projectId: String!) {
        project(id: $projectId) {
          services {
            edges {
              node {
                id
                name
                projectId
                createdAt
                updatedAt
                deployments(first: 1) {
                  edges {
                    node {
                      id
                      status
                      createdAt
                      updatedAt
                      url
                      environmentId
                    }
                  }
                }
              }
            }
          }
        }
      }
    `

    try {
      const response = await this.client.request<{
        project: {
          services: {
            edges: Array<{ node: ServiceInfo }>
          }
        }
      }>(query, { projectId: this.projectId })

      return response.project.services.edges.map((edge) => edge.node)
    } catch (error) {
      console.error(`[v0] Failed to sync services:`, error)
      throw error
    }
  }

  /**
   * Find a service by name in the current project
   */
  async findServiceByName(name: string): Promise<ServiceInfo | null> {
    const services = await this.syncAllServices()
    const match = services.find((svc) => svc.name === name)
    return match ?? null
  }

  /**
   * Delete a service from Railway
   */
  async deleteService(serviceId: string): Promise<void> {
    console.log(`[v0] Deleting service ${serviceId}`)

    // CRITICAL: Prevent control plane suicide
    this.preventSuicide(serviceId, "delete")

    const mutation = `
      mutation ServiceDelete($id: String!) {
        serviceDelete(id: $id)
      }
    `

    try {
      await this.client.request(mutation, { id: serviceId })
      console.log(`[v0] Service ${serviceId} deleted successfully`)
    } catch (error) {
      console.error(`[v0] Failed to delete service ${serviceId}:`, error)
      throw error
    }
  }

  async getServiceLogs(deploymentId: string): Promise<string[]> {
    // Basic implementation for logs query
     const query = `
      query DeploymentLogs($deploymentId: String!) {
        deploymentLogs(deploymentId: $deploymentId) {
          message
          severity
          timestamp
        }
      }
    `
    try {
        // Mock return for now as we don't have the exact log type
        // await this.client.request(query, { deploymentId })
        return ["Logs not yet implemented via GraphQL transport"]
    } catch (error) {
        return []
    }
  }
}

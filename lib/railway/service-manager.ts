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
  async createService(name: string, projectId = this.projectId): Promise<string> {
    console.log(`[v0] Creating service ${name}`)
    const mutation = `
      mutation ServiceCreate($projectId: String!, $name: String!) {
        serviceCreate(input: { projectId: $projectId, name: $name }) {
          id
        }
      }
    `
    try {
      const response = await this.client.request<{ serviceCreate: { id: string } }>(mutation, {
        projectId,
        name,
      })
      console.log(`[v0] Created service ${name} (ID: ${response.serviceCreate.id})`)
      return response.serviceCreate.id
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
   * Deploy a service from a specific image
   */
  async deployService(serviceId: string, image: string): Promise<void> {
    console.log(`[v0] Deploying service ${serviceId} with image ${image}`)
    const mutation = `
      mutation ServiceInstanceDeploy($serviceId: String!, $image: String!) {
        serviceInstanceDeploy(serviceId: $serviceId, image: $image)
      }
    `

    try {
      await this.client.request(mutation, { serviceId, image })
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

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
  deployments: {
    edges: Array<{
      node: {
        id: string
        status: string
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
   * Start a service by redeploying it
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
   * Get current deployment status for a service
   */
  async getServiceStatus(serviceId: string): Promise<DeploymentStatus | null> {
    const query = `
      query GetService($serviceId: String!) {
        service(id: $serviceId) {
          id
          name
          deployments(first: 1, orderBy: { createdAt: DESC }) {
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
                deployments(first: 1, orderBy: { createdAt: DESC }) {
                  edges {
                    node {
                      id
                      status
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
}

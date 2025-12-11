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
  source?: ServiceSource | null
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

interface ServiceVariable {
  name: string
  value: string
}

interface ServiceSource {
  type: string
  image?: string
  repo?: string
  branch?: string
}

export class RailwayServiceManager {
  private client: GraphQLClient
  private projectId: string
  private protectedServiceIds: Set<string>

  constructor() {
    this.client = createRailwayClient()

    const projectId = process.env.RAILWAY_PROJECT_ID
    const protectedIds = this.getProtectedServiceIds()

    if (!projectId) {
      throw new Error("RAILWAY_PROJECT_ID environment variable is required")
    }

    if (protectedIds.size === 0) {
      throw new Error(
        "RAILWAY_PROTECTED_SERVICE_IDS or RAILWAY_SERVICE_ID environment variable is required (for suicide prevention)",
      )
    }

    this.projectId = projectId
    this.protectedServiceIds = protectedIds
  }

  /**
   * Get protected service IDs from environment variables
   * Supports RAILWAY_PROTECTED_SERVICE_IDS (comma-separated) and RAILWAY_SERVICE_ID (single, for backward compatibility)
   */
  private getProtectedServiceIds(): Set<string> {
    const ids = new Set<string>()

    // Check for comma-separated list of protected service IDs
    const protectedIdsEnv = process.env.RAILWAY_PROTECTED_SERVICE_IDS
    if (protectedIdsEnv) {
      protectedIdsEnv
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0)
        .forEach((id) => ids.add(id))
    }

    // Also include RAILWAY_SERVICE_ID for backward compatibility
    const serviceId = process.env.RAILWAY_SERVICE_ID
    if (serviceId) {
      ids.add(serviceId.trim())
    }

    return ids
  }

  /**
   * SUICIDE PREVENTION: Check if target service is in the protected services list
   */
  private preventSuicide(serviceId: string, operation: string): void {
    if (this.protectedServiceIds.has(serviceId)) {
      throw new Error(
        `SUICIDE PREVENTION: Cannot ${operation} protected service (${serviceId}). ` +
          `This service is protected from ${operation} operations.`,
      )
    }
  }

  /**
   * Extract headers from error object (handles various formats from graphql-request)
   * Returns a normalized object with lowercase keys for case-insensitive lookup
   */
  private extractHeaders(error: any): Record<string, any> {
    const rawHeaders = 
      error?.response?.headers || 
      error?.headers || 
      error?.response?.rawHeaders
    
    const headers: Record<string, any> = {}
    
    if (!rawHeaders) return headers
    
    // Convert Headers object to plain object if needed
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
    } else if (Array.isArray(rawHeaders)) {
      // rawHeaders might be an array of [key, value] pairs
      for (let i = 0; i < rawHeaders.length; i += 2) {
        const key = rawHeaders[i]
        const value = rawHeaders[i + 1]
        if (key) headers[key.toLowerCase()] = value
      }
    } else if (typeof rawHeaders === "object" && rawHeaders !== null) {
      // Plain object - normalize keys to lowercase for case-insensitive lookup
      // Note: typeof null === "object" in JavaScript, so we need explicit null check
      try {
        Object.keys(rawHeaders).forEach(key => {
          headers[key.toLowerCase()] = rawHeaders[key]
        })
      } catch (e) {
        // If Object.keys fails (e.g., rawHeaders is a DOM Document or other non-plain object),
        // just return empty headers object
        console.warn("[RailwayServiceManager] Could not extract headers from object:", e)
      }
    }
    
    return headers
  }

  /**
   * Get a header value (case-insensitive)
   */
  private getHeader(headers: Record<string, any>, name: string): any {
    const lowerName = name.toLowerCase()
    return headers[lowerName]
  }

  /**
   * Check if an error is a rate limit error (429)
   */
  private isRateLimitError(error: any): boolean {
    if (!error) return false
    
    // Check status code
    const status = error?.response?.status || error?.status || error?.code
    if (status === 429) return true
    
    // Check error message
    const message = String(error?.message || "").toLowerCase()
    if (message.includes("429") || message.includes("rate limit")) return true
    
    // Check GraphQL error code
    const errorCode = error?.response?.errors?.[0]?.extensions?.code
    if (errorCode === 429) return true
    
    return false
  }

  /**
   * Retry a request with exponential backoff on rate limit errors
   */
  private async withRetry<T>(
    operation: () => Promise<T>,
    maxRetries: number = 3,
    baseDelay: number = 2000,
  ): Promise<T> {
    let lastError: any
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await operation()
      } catch (error: any) {
        lastError = error
        
        // Only retry on rate limit errors
        if (!this.isRateLimitError(error) || attempt === maxRetries) {
          throw error
        }
        
        // Extract rate limit information from Railway API response
        let delay = Math.min(baseDelay * Math.pow(2, attempt), 30000) // Default exponential backoff
        let rateLimitDetails = ""
        
        // Extract headers from error (handles various formats)
        const headers = this.extractHeaders(error)
        
        // Check for Retry-After header (Railway API provides this in seconds)
        const retryAfter = this.getHeader(headers, "retry-after")
        if (retryAfter) {
          // Retry-After is in seconds (number or string)
          const retrySeconds = typeof retryAfter === "string" ? parseInt(retryAfter, 10) : retryAfter
          if (!isNaN(retrySeconds) && retrySeconds > 0) {
            delay = retrySeconds * 1000 // Convert to milliseconds
            rateLimitDetails += ` | Retry-After: ${retrySeconds}s`
          }
        }
        
        // Check for X-RateLimit-* headers (Railway API provides these)
        const rateLimitInfo: string[] = []
        const rateLimitLimit = this.getHeader(headers, "x-ratelimit-limit")
        if (rateLimitLimit) {
          rateLimitInfo.push(`Limit: ${rateLimitLimit}`)
        }
        const rateLimitRemaining = this.getHeader(headers, "x-ratelimit-remaining")
        if (rateLimitRemaining !== undefined) {
          rateLimitInfo.push(`Remaining: ${rateLimitRemaining}`)
        }
        const rateLimitReset = this.getHeader(headers, "x-ratelimit-reset")
        if (rateLimitReset) {
          // X-RateLimit-Reset is a UNIX timestamp in seconds
          const resetTimestamp = typeof rateLimitReset === "string" ? parseInt(rateLimitReset, 10) : rateLimitReset
          if (!isNaN(resetTimestamp)) {
            const resetDate = new Date(resetTimestamp * 1000) // Convert seconds to milliseconds
            const now = Date.now()
            const secondsUntilReset = Math.max(0, Math.floor((resetTimestamp * 1000 - now) / 1000))
            rateLimitInfo.push(`Resets: ${resetDate.toISOString()} (in ${secondsUntilReset}s)`)
          }
        }
        
        if (rateLimitInfo.length > 0) {
          rateLimitDetails += ` | ${rateLimitInfo.join(", ")}`
        }
        
        // Extract Railway API error message
        if (error?.response?.errors?.[0]?.message) {
          rateLimitDetails += ` | Error: ${error.response.errors[0].message}`
        }
        
        // Log all headers for debugging (if in development)
        if (process.env.NODE_ENV === "development" && Object.keys(headers).length > 0) {
          console.log(`[v0] Rate limit headers:`, JSON.stringify(headers, null, 2))
        }
        
        console.log(
          `[v0] Rate limit hit (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms...${rateLimitDetails}`,
        )
        
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
    }
    
    throw lastError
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
        } catch (connectError: any) {
          // If image connection fails, log the error but don't fail service creation
          // The image can be connected later during deploy, but we should surface the error
          console.warn(`[v0] Failed to connect image to newly created service:`, connectError)
          // Re-throw with a clearer message so the caller knows the image connection failed
          throw new Error(`Service created but failed to connect image "${image}": ${connectError.message || connectError}`)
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
    
    // Validate image format
    if (!image || image.trim().length === 0) {
      throw new Error("Image name cannot be empty")
    }

    // Basic validation: image should contain at least a name (e.g., "nginx" or "nginx:latest" or "ghcr.io/org/app:tag")
    const imageParts = image.split("/")
    if (imageParts.length === 0 || imageParts[imageParts.length - 1].trim().length === 0) {
      throw new Error(`Invalid image format: "${image}". Expected format: "image:tag" or "registry/image:tag"`)
    }
    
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
    } catch (error: any) {
      console.error(`[v0] Failed to connect image to service ${serviceId}:`, error)
      
      // Extract meaningful error message from Railway API response
      let errorMessage = `Failed to connect image "${image}" to service`
      
      if (error?.response?.errors) {
        const railwayError = error.response.errors[0]
        if (railwayError?.message) {
          errorMessage = railwayError.message
        }
      } else if (error?.message) {
        errorMessage = error.message
      }
      
      // Check for common image-related errors
      const errorStr = JSON.stringify(error).toLowerCase()
      if (errorStr.includes("not found") || errorStr.includes("does not exist") || errorStr.includes("image not found")) {
        throw new Error(`Image "${image}" not found. Please verify the image exists in the registry and is accessible. ${errorMessage}`)
      }
      if (errorStr.includes("unauthorized") || errorStr.includes("authentication")) {
        throw new Error(`Authentication failed for image "${image}". The image may be private and require registry credentials. ${errorMessage}`)
      }
      if (errorStr.includes("invalid") || errorStr.includes("malformed")) {
        throw new Error(`Invalid image reference "${image}". Please check the format (e.g., "nginx:latest" or "ghcr.io/org/app:tag"). ${errorMessage}`)
      }
      
      throw new Error(errorMessage)
    }
  }

  /**
   * Deploy a service from a specific image
   */
  async deployService(serviceId: string, image: string, environmentId: string): Promise<void> {
    console.log(`[v0] Deploying service ${serviceId} with image ${image}`)
    
    // CRITICAL: Prevent control plane suicide
    this.preventSuicide(serviceId, "deploy")

    try {
      // First, try to connect the image source if not already connected
      try {
        await this.connectImageSource(serviceId, image, environmentId)
      } catch (connectError: any) {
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
        } catch (updateError: any) {
          // If both fail, this likely means the image doesn't exist or is invalid
          // Don't proceed with deployment if we can't set the image source
          const errorMsg = updateError?.message || connectError?.message || "Unknown error"
          throw new Error(`Failed to connect or update image "${image}" for service. ${errorMsg}`)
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
   * Batch fetch variables for multiple services in a single GraphQL query
   * Uses GraphQL aliasing to query multiple services at once
   */
  async getVariablesForServices(
    serviceIds: string[],
    environmentId: string,
  ): Promise<Record<string, Record<string, string>>> {
    if (serviceIds.length === 0) {
      return {}
    }

    // Build a query with aliases for each service
    // GraphQL aliases allow us to query the same field multiple times with different arguments
    const aliases = serviceIds.map((id, index) => {
      // Sanitize service ID for use as GraphQL alias (alphanumeric and underscore only)
      const alias = `vars${index}`
      return `${alias}: variables(projectId: $projectId, serviceId: $serviceId${index}, environmentId: $environmentId) {
        name
        value
      }`
    })

    const query = `
      query GetVariablesForServices(
        $projectId: String!
        ${serviceIds.map((_, index) => `$serviceId${index}: String!`).join(", ")}
        $environmentId: String!
      ) {
        ${aliases.join("\n        ")}
      }
    `

    // Build variables object
    const variables: Record<string, string> = { projectId: this.projectId, environmentId }
    serviceIds.forEach((id, index) => {
      variables[`serviceId${index}`] = id
    })

    const response = await this.withRetry(async () => {
      return await this.client.request<Record<string, ServiceVariable[]>>(query, variables)
    })

    // Map the aliased responses back to service IDs
    const result: Record<string, Record<string, string>> = {}
    serviceIds.forEach((serviceId, index) => {
      const alias = `vars${index}`
      const serviceVariables = response[alias] || []
      const variablesMap: Record<string, string> = {}
      serviceVariables.forEach((v) => {
        variablesMap[v.name] = v.value
      })
      result[serviceId] = variablesMap
    })

    return result
  }

  /**
   * Get service source configuration (image, repo, etc.)
   * Checks service instance source first (environment-specific), then falls back to service-level source
   */
  async getServiceSource(serviceId: string, environmentId: string): Promise<ServiceSource | null> {
    const query = `
      query GetServiceSource($serviceId: String!, $environmentId: String!) {
        service(id: $serviceId) {
          id
          source {
            type
            image
            repo
            branch
          }
        }
        serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
          source {
            type
            image
            repo
            branch
          }
        }
      }
    `

    try {
      const response = await this.client.request<{
        service: {
          id: string
          source: ServiceSource | null
        }
        serviceInstance: {
          source: ServiceSource | null
        } | null
      }>(query, { serviceId, environmentId })

      // Prefer service instance source (environment-specific) over service-level source
      return response.serviceInstance?.source ?? response.service.source
    } catch (error) {
      // If serviceInstance query fails (e.g., not supported by API), fall back to service-level source
      console.warn(`[v0] Failed to get service instance source, falling back to service-level source for ${serviceId}:`, error)
      
      // Fallback query for service-level source only
      const fallbackQuery = `
        query GetServiceSourceFallback($serviceId: String!) {
          service(id: $serviceId) {
            id
            source {
              type
              image
              repo
              branch
            }
          }
        }
      `
      
      try {
        const fallbackResponse = await this.client.request<{
          service: {
            id: string
            source: ServiceSource | null
          }
        }>(fallbackQuery, { serviceId })
        return fallbackResponse.service.source
      } catch (fallbackError) {
        console.error(`[v0] Failed to get source for service ${serviceId}:`, fallbackError)
        return null
      }
    }
  }

  /**
   * Check if an error indicates the service was not found
   */
  private isServiceNotFoundError(error: any): boolean {
    if (!error) return false
    
    // Check for common "not found" indicators in Railway API errors
    const errorStr = JSON.stringify(error).toLowerCase()
    const errorMessage = error?.message?.toLowerCase() || ""
    const responseErrors = error?.response?.errors || []
    
    // Check error message
    if (errorMessage.includes("not found") || 
        errorMessage.includes("does not exist") ||
        errorMessage.includes("service not found")) {
      return true
    }
    
    // Check response errors
    for (const err of responseErrors) {
      const errMsg = (err?.message || "").toLowerCase()
      if (errMsg.includes("not found") || 
          errMsg.includes("does not exist") ||
          errMsg.includes("service not found")) {
        return true
      }
    }
    
    // Check if service is null in response (service was deleted)
    if (error?.response?.data?.service === null) {
      return true
    }
    
    return false
  }

  /**
   * Get full service details including variables and source
   */
  async getServiceDetails(serviceId: string, environmentId: string): Promise<{
    service: ServiceInfo
    source: ServiceSource | null
  } | null> {
    const query = `
      query GetServiceDetails($serviceId: String!, $environmentId: String!) {
        service(id: $serviceId) {
          id
          name
          projectId
          createdAt
          updatedAt
          source {
            type
            image
            repo
            branch
          }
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
        serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
          source {
            type
            image
            repo
            branch
          }
        }
      }
    `

    try {
      // Fetch service info and service instance source
      const serviceResponse = await this.client.request<{
        service: ServiceInfo & { source: ServiceSource | null }
        serviceInstance: {
          source: ServiceSource | null
        } | null
      }>(query, { serviceId, environmentId })

      if (!serviceResponse.service) {
        return null
      }

      // Prefer service instance source (environment-specific) over service-level source
      const source = serviceResponse.serviceInstance?.source ?? serviceResponse.service.source

      return {
        service: {
          id: serviceResponse.service.id,
          name: serviceResponse.service.name,
          projectId: serviceResponse.service.projectId,
          createdAt: serviceResponse.service.createdAt,
          updatedAt: serviceResponse.service.updatedAt,
          deployments: serviceResponse.service.deployments,
        },
        source,
      }
    } catch (error: any) {
      // If serviceInstance query fails (e.g., not supported by API), try fallback with service-level source only
      const errorStr = String(error?.message || "").toLowerCase()
      if (errorStr.includes("serviceinstance") || errorStr.includes("unknown field") || errorStr.includes("cannot query")) {
        console.warn(`[v0] ServiceInstance query not supported, falling back to service-level source for ${serviceId}`)
        
        // Fallback query without serviceInstance
        const fallbackQuery = `
          query GetServiceDetailsFallback($serviceId: String!) {
            service(id: $serviceId) {
              id
              name
              projectId
              createdAt
              updatedAt
              source {
                type
                image
                repo
                branch
              }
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
        `
        
        try {
          const fallbackResponse = await this.client.request<{
            service: ServiceInfo & { source: ServiceSource | null }
          }>(fallbackQuery, { serviceId })

          if (!fallbackResponse.service) {
            return null
          }

          return {
            service: {
              id: fallbackResponse.service.id,
              name: fallbackResponse.service.name,
              projectId: fallbackResponse.service.projectId,
              createdAt: fallbackResponse.service.createdAt,
              updatedAt: fallbackResponse.service.updatedAt,
              deployments: fallbackResponse.service.deployments,
            },
            source: fallbackResponse.service.source,
          }
        } catch (fallbackError: any) {
          // Only log non-"not found" errors to reduce noise
          const isServiceNotFound = this.isServiceNotFoundError(fallbackError)
          if (!isServiceNotFound) {
            console.error(`[v0] Failed to get service details for ${serviceId}:`, fallbackError)
          }
          return null
        }
      }
      
      // Only log non-"not found" errors to reduce noise
      const isServiceNotFound = this.isServiceNotFoundError(error)
      if (!isServiceNotFound) {
        console.error(`[v0] Failed to get service details for ${serviceId}:`, error)
      }
      return null
    }
  }

  /**
   * List all services from Railway project
   */
  async listServices(): Promise<ServiceInfo[]> {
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
      const response = await this.withRetry(async () => {
        return await this.client.request<{
          project: {
            services: {
              edges: Array<{ node: ServiceInfo }>
            }
          }
        }>(query, { projectId: this.projectId })
      })

      return response.project.services.edges.map((edge) => edge.node)
    } catch (error: any) {
      // Extract detailed error information from Railway API
      let errorMessage = error?.message || "Unknown error"
      
      // GraphQL errors from graphql-request have response.errors array
      if (error?.response?.errors?.[0]) {
        const graphqlError = error.response.errors[0]
        if (graphqlError.message) {
          errorMessage += ` | Railway API Error: ${graphqlError.message}`
        }
        // Check for extensions (often contains additional error details)
        if (graphqlError.extensions) {
          const extStr = JSON.stringify(graphqlError.extensions)
          if (extStr && extStr !== "{}") {
            errorMessage += ` | Extensions: ${extStr}`
          }
        }
      }
      
      // Check for rate limit headers (Railway API provides these)
      const headers = this.extractHeaders(error)
      
      if (Object.keys(headers).length > 0) {
        const rateLimitHeaders: string[] = []
        
        // Check for Retry-After (Railway provides this in seconds)
        const retryAfter = this.getHeader(headers, "retry-after")
        if (retryAfter) {
          rateLimitHeaders.push(`Retry-After: ${retryAfter}s`)
        }
        
        // Check for X-RateLimit-* headers (Railway provides these)
        const rateLimitLimit = this.getHeader(headers, "x-ratelimit-limit")
        if (rateLimitLimit) {
          rateLimitHeaders.push(`Limit: ${rateLimitLimit}`)
        }
        const rateLimitRemaining = this.getHeader(headers, "x-ratelimit-remaining")
        if (rateLimitRemaining !== undefined) {
          rateLimitHeaders.push(`Remaining: ${rateLimitRemaining}`)
        }
        const rateLimitReset = this.getHeader(headers, "x-ratelimit-reset")
        if (rateLimitReset) {
          // X-RateLimit-Reset is a UNIX timestamp in seconds
          const resetTimestamp = typeof rateLimitReset === "string" ? parseInt(rateLimitReset, 10) : rateLimitReset
          if (!isNaN(resetTimestamp)) {
            const resetDate = new Date(resetTimestamp * 1000)
            const now = Date.now()
            const secondsUntilReset = Math.max(0, Math.floor((resetTimestamp * 1000 - now) / 1000))
            rateLimitHeaders.push(`Resets: ${resetDate.toISOString()} (in ${secondsUntilReset}s)`)
          }
        }
        const rateLimitUsed = this.getHeader(headers, "x-ratelimit-used")
        if (rateLimitUsed !== undefined) {
          rateLimitHeaders.push(`Used: ${rateLimitUsed}`)
        }
        
        if (rateLimitHeaders.length > 0) {
          errorMessage += ` | Rate Limit: ${rateLimitHeaders.join(", ")}`
        }
        
        // Log all headers for debugging
        const headersStr = JSON.stringify(headers)
        if (headersStr && headersStr !== "{}") {
          errorMessage += ` | All Headers: ${headersStr}`
        }
      }
      
      // Check response body/data for additional error info
      if (error?.response?.data && typeof error.response.data === "object") {
        const dataStr = JSON.stringify(error.response.data)
        if (dataStr && dataStr !== "{}" && !dataStr.includes(errorMessage)) {
          errorMessage += ` | Response Data: ${dataStr}`
        }
      }
      
      console.error(`[v0] Failed to list services: ${errorMessage}`)
      
      // Log full error structure for debugging (especially to see what Railway sends)
      try {
        const errorDump: any = {
          message: error?.message,
          status: error?.status || error?.response?.status,
          code: error?.code,
          response: {
            status: error?.response?.status,
            statusText: error?.response?.statusText,
            headers: error?.response?.headers || error?.response?.rawHeaders || error?.headers,
            errors: error?.response?.errors,
            data: error?.response?.data,
          },
          request: error?.request ? {
            url: error?.request?.url,
            method: error?.request?.method,
            headers: error?.request?.headers,
          } : undefined,
        }
        console.error(`[v0] Full error structure:`, JSON.stringify(errorDump, null, 2))
      } catch (dumpError) {
        // Fallback to simple stringify if structured dump fails
        console.error(`[v0] Full error object:`, JSON.stringify(error, null, 2))
      }
      
      throw error
    }
  }

  /**
   * Find a service by name in the current project
   */
  async findServiceByName(name: string): Promise<ServiceInfo | null> {
    const services = await this.listServices()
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

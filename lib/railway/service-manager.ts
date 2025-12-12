import type { GraphQLClient } from "graphql-request"
import { createRailwayClient } from "./client"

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
        "RAILWAY_PROTECTED_SERVICE_IDS environment variable is required (for suicide prevention)",
      )
    }

    this.projectId = projectId
    this.protectedServiceIds = protectedIds
  }

  /**
   * Get protected service IDs from environment variables
   * Supports RAILWAY_PROTECTED_SERVICE_IDS (comma-separated)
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
  async createService(name: string, projectId = this.projectId, image: string, environmentId?: string): Promise<string> {
    console.log(`[v0] Creating service ${name} with image ${image}`)
    
    // Build input with required source field for image
    // Note: Image validation is now handled at the Zod schema level
    // ServiceSourceInput has image: String and repo: String fields (no type field)
    const input: { projectId: string; name: string; source: { image: string } } = {
      projectId,
      name,
      source: {
        image,
      },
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
      console.log(`[v0] Created service ${name} (ID: ${serviceId}) with image ${image}`)

      // Note: Source is now set during creation in a single mutation, so no post-creation validation needed
      // Railway's GraphQL schema doesn't support querying the source field on Service type anyway

      return serviceId
    } catch (error: any) {
      // Extract all error messages from Railway API response
      const allErrors = this.extractAllRailwayErrors(error)
      const errorMessage = allErrors.length > 1 
        ? `${allErrors[0]} (${allErrors.length} total errors: ${allErrors.slice(1).join(", ")})`
        : allErrors[0]
      
      const errorStr = JSON.stringify(error).toLowerCase()
      
      // Check for common image-related errors and provide user-friendly messages
      if (errorStr.includes("not found") || errorStr.includes("does not exist") || errorStr.includes("image not found")) {
        throw new Error(`Image "${image}" not found. Please verify the image exists in the registry and is accessible. ${errorMessage}`)
      }
      if (errorStr.includes("unauthorized") || errorStr.includes("authentication")) {
        throw new Error(`Authentication failed for image "${image}". The image may be private and require registry credentials. ${errorMessage}`)
      }
      if (errorStr.includes("invalid") || errorStr.includes("malformed") || errorStr.includes("problem processing")) {
        throw new Error(`Invalid image reference "${image}". Please check the format (e.g., "nginx:latest" or "ghcr.io/org/app:tag"). ${errorMessage}`)
      }
      
      // Re-throw with enhanced error message
      throw new Error(
        `Failed to create service "${name}" with image "${image}". ${errorMessage}`
      )
    }
  }


  /**
   * Extract all error messages from Railway API error response
   * Includes error codes, paths, and extensions for better context
   */
  private extractAllRailwayErrors(error: any): string[] {
    const errors: string[] = []
    
    if (error?.response?.errors && Array.isArray(error.response.errors)) {
      for (const err of error.response.errors) {
        const parts: string[] = []
        
        // Add error message
        if (err?.message) {
          parts.push(err.message)
        }
        
        // Add path information if available (shows which field/argument caused the error)
        if (err?.path && Array.isArray(err.path) && err.path.length > 0) {
          const pathStr = err.path.join(" → ")
          parts.push(`(at ${pathStr})`)
        }
        
        // Add error code from extensions if available
        if (err?.extensions?.code) {
          parts.push(`[${err.extensions.code}]`)
        }
        
        // Combine all parts into a single error string
        const errorStr = parts.join(" ")
        if (errorStr.trim().length > 0 && !errors.includes(errorStr)) {
          errors.push(errorStr)
        }
      }
    }
    
    // If no errors found in response, try to extract from top-level message
    if (errors.length === 0 && error?.message) {
      errors.push(error.message)
    }
    
    return errors.length > 0 ? errors : ["Unknown error"]
  }

  /**
   * Start a service by deploying it
   */
  async startService(serviceId: string, environmentId: string): Promise<void> {
    console.log(`[v0] Starting service ${serviceId}`)

    // Just call serviceInstanceDeploy directly - no service details needed
    const mutation = `
      mutation ServiceInstanceDeploy($serviceId: String!, $environmentId: String!) {
        serviceInstanceDeploy(serviceId: $serviceId, environmentId: $environmentId)
      }
    `

    await this.client.request(mutation, { serviceId, environmentId })
    console.log(`[v0] Service ${serviceId} deploy initiated`)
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

    await this.client.request(mutation, { id: deploymentId })
    console.log(`[v0] Service ${serviceId} stopped successfully`)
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
      query GetServiceDetails($serviceId: String!) {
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
      const serviceResponse = await this.client.request<{
        service: ServiceInfo & { source: ServiceSource | null }
      }>(query, { serviceId })

      if (!serviceResponse.service) {
        return null
      }

      return {
        service: {
          id: serviceResponse.service.id,
          name: serviceResponse.service.name,
          projectId: serviceResponse.service.projectId,
          createdAt: serviceResponse.service.createdAt,
          updatedAt: serviceResponse.service.updatedAt,
          deployments: serviceResponse.service.deployments,
        },
        source: serviceResponse.service.source,
      }
    } catch (error: any) {
      if (this.isServiceNotFoundError(error)) {
        return null
      }
      throw error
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

    await this.client.request(mutation, { id: serviceId })
    console.log(`[v0] Service ${serviceId} deleted successfully`)
  }
}

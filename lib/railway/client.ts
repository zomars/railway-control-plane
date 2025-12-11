import { GraphQLClient } from "graphql-request"
import type { RequestDocument, RequestOptions } from "graphql-request"

/**
 * Simple rate limiter to prevent exceeding Hobby plan limits (10 requests/second)
 * Uses a token bucket algorithm
 */
class RateLimiter {
  private tokens: number
  private lastRefill: number
  private readonly maxTokens: number
  private readonly refillRate: number // tokens per second

  constructor(maxRequestsPerSecond: number = 9) {
    // Keep 1 request/second buffer to avoid hitting the limit
    this.maxTokens = maxRequestsPerSecond
    this.tokens = maxRequestsPerSecond
    this.refillRate = maxRequestsPerSecond
    this.lastRefill = Date.now()
  }

  async acquire(): Promise<void> {
    const now = Date.now()
    const elapsed = now - this.lastRefill
    
    // Refill tokens based on elapsed time
    if (elapsed > 0) {
      const tokensToAdd = (elapsed / 1000) * this.refillRate
      this.tokens = Math.min(this.maxTokens, this.tokens + tokensToAdd)
      this.lastRefill = now
    }

    // If we have tokens, use one immediately
    if (this.tokens >= 1) {
      this.tokens -= 1
      return
    }

    // Otherwise, wait until we have a token
    const waitTime = ((1 - this.tokens) / this.refillRate) * 1000
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(waitTime)))
    
    // After waiting, we should have at least 1 token
    this.tokens = Math.max(0, this.tokens - 1)
    this.lastRefill = Date.now()
  }
}

// Global rate limiter instance (shared across all requests)
const rateLimiter = new RateLimiter(9) // 9 requests/second to stay under 10/second limit

/**
 * Global error handler for Railway GraphQL API errors
 * Extracts and logs full error details including GraphQL error information
 */
function handleGraphQLError(error: any): void {
  const graphqlError = error?.response?.errors?.[0]
  const message = graphqlError?.message || error?.message || "Unknown error"
  const traceId = graphqlError?.traceId || graphqlError?.extensions?.traceId
  const statusCode = error?.response?.status || error?.status
  
  // Extract request details
  const requestQuery = error?.request?.query || error?.request?.document
  const requestVariables = error?.request?.variables
  
  // Extract response headers
  const rawHeaders = error?.response?.headers
  const responseHeaders = rawHeaders
    ? (rawHeaders instanceof Headers
        ? Object.fromEntries(rawHeaders.entries())
        : rawHeaders)
    : null
  
  // Log full error details for debugging
  console.error(`[Railway GraphQL Error]:`, {
    message,
    traceId,
    statusCode,
    graphqlError: graphqlError ? {
      message: graphqlError.message,
      traceId: graphqlError.traceId,
      extensions: graphqlError.extensions,
      path: graphqlError.path,
    } : null,
    response: error?.response ? {
      status: error.response.status,
      statusText: error.response.statusText,
      errors: error.response.errors,
      headers: responseHeaders,
    } : null,
    request: requestQuery || requestVariables ? {
      query: requestQuery,
      variables: requestVariables,
    } : null,
  })
}

export function createRailwayClient() {
  const token = process.env.RAILWAY_API_TOKEN

  if (!token) {
    throw new Error("RAILWAY_API_TOKEN environment variable is required")
  }

  const client = new GraphQLClient("https://backboard.railway.app/graphql/v2", {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  })

  // Wrap the request method to add rate limiting using a Proxy
  // This preserves TypeScript types while adding rate limiting
  const originalRequest = client.request.bind(client)
  
  // Create a proxy that intercepts request calls
  const proxiedClient = new Proxy(client, {
    get(target, prop) {
      if (prop === "request") {
        // Return a rate-limited version of request with global error handling
        return async function<T = any, V = any>(
          documentOrOptions: any,
          ...args: any[]
        ): Promise<T> {
          await rateLimiter.acquire()
          try {
            // Handle both overloads: (document, ...args) and (options)
            // Check if documentOrOptions is an object before using 'in' operator
            const isObject = documentOrOptions !== null && typeof documentOrOptions === "object"
            const isOptionsFormat = isObject && "document" in documentOrOptions
            
            if (isOptionsFormat) {
              // Options object format
              return await originalRequest(documentOrOptions)
            } else {
              // Document + variables format (string or other)
              // Handle variables and optional headers
              if (args.length === 0) {
                return await originalRequest(documentOrOptions)
              } else if (args.length === 1) {
                return await originalRequest(documentOrOptions, args[0])
              } else {
                return await originalRequest(documentOrOptions, args[0], args[1])
              }
            }
          } catch (error) {
            // Global error handler logs all GraphQL errors with full details
            handleGraphQLError(error)
            // Re-throw so callers can still handle errors if needed
            throw error
          }
        }
      }
      return target[prop as keyof typeof target]
    },
  })

  return proxiedClient
}

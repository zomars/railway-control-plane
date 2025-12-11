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
  const allErrors = error?.response?.errors || []
  const primaryError = allErrors[0]
  const message = primaryError?.message || error?.message || "Unknown error"
  const traceId = primaryError?.traceId || primaryError?.extensions?.traceId
  const statusCode = error?.response?.status || error?.status
  
  // Extract request details
  const requestQuery = error?.request?.query || error?.request?.document
  const requestVariables = error?.request?.variables
  
  // Extract mutation/query name from query string for better context
  let operationName: string | null = null
  if (requestQuery) {
    const operationMatch = requestQuery.match(/(?:mutation|query)\s+(\w+)/i)
    if (operationMatch) {
      operationName = operationMatch[1]
    }
  }
  
  // Extract response headers
  const rawHeaders = error?.response?.headers
  const responseHeaders = rawHeaders
    ? (rawHeaders instanceof Headers
        ? Object.fromEntries(rawHeaders.entries())
        : rawHeaders)
    : null
  
  // Process all errors with detailed information
  const processedErrors = allErrors.map((err: any, index: number) => {
    const errorInfo: any = {
      index: index + 1,
      message: err.message || "Unknown error",
    }
    
    // Add path information if available (shows which field/argument caused the error)
    if (err.path && Array.isArray(err.path) && err.path.length > 0) {
      errorInfo.path = err.path
      errorInfo.pathString = err.path.join(" → ")
    }
    
    // Add extensions if available (may contain error codes, validation details)
    if (err.extensions) {
      errorInfo.extensions = {}
      if (err.extensions.code) {
        errorInfo.extensions.code = err.extensions.code
      }
      if (err.extensions.traceId) {
        errorInfo.extensions.traceId = err.extensions.traceId
      }
      // Include all other extension fields
      const otherExtensions = Object.keys(err.extensions).filter(
        key => !["code", "traceId"].includes(key)
      )
      if (otherExtensions.length > 0) {
        errorInfo.extensions.other = {}
        otherExtensions.forEach(key => {
          errorInfo.extensions.other[key] = err.extensions[key]
        })
      }
    }
    
    // Add traceId if present at error level
    if (err.traceId) {
      errorInfo.traceId = err.traceId
    }
    
    return errorInfo
  })
  
  // Build comprehensive error log
  const errorLog: any = {
    message: allErrors.length > 1 ? `${message} (${allErrors.length} errors)` : message,
    traceId,
    statusCode,
    operation: operationName || "Unknown",
    errors: processedErrors.length > 0 ? processedErrors : null,
  }
  
  // Add request information
  if (requestQuery || requestVariables) {
    errorLog.request = {}
    if (requestQuery) {
      errorLog.request.query = requestQuery.trim()
    }
    if (requestVariables) {
      errorLog.request.variables = requestVariables
    }
  }
  
  // Add response information
  if (error?.response) {
    errorLog.response = {
      status: error.response.status,
      statusText: error.response.statusText,
      headers: responseHeaders,
    }
  }
  
  // Log full error details for debugging
  console.error(`[Railway GraphQL Error]:`, JSON.stringify(errorLog, null, 2))
  
  // Also log a concise summary for quick debugging
  if (processedErrors.length > 0) {
    const errorSummary = processedErrors.map((err: any) => {
      const parts = [err.message]
      if (err.pathString) {
        parts.push(`at ${err.pathString}`)
      }
      if (err.extensions?.code) {
        parts.push(`[${err.extensions.code}]`)
      }
      return parts.join(" ")
    }).join("; ")
    console.error(`[Railway GraphQL Error Summary]: ${errorSummary}`)
  }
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

import { GraphQLClient } from "graphql-request"
import type { RequestDocument, RequestOptions } from "graphql-request"
import { getGraphQLErrors, getErrorMessage, getErrorStatus, getErrorHeaders, hasRequest, hasResponse } from "@/lib/types/errors"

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
 * Type guard to check if value is a GraphQL error object
 */
function isGraphQLError(err: unknown): err is { message?: unknown; path?: unknown; extensions?: unknown; traceId?: unknown } {
  return typeof err === "object" && err !== null
}

/**
 * Global error handler for Railway GraphQL API errors
 * Extracts and logs full error details including GraphQL error information
 */
function handleGraphQLError(error: unknown): void {
  const allErrors = getGraphQLErrors(error)
  const primaryError = allErrors[0]
  
  let message = "Unknown error"
  if (isGraphQLError(primaryError) && typeof primaryError.message === "string") {
    message = primaryError.message
  } else {
    message = getErrorMessage(error)
  }
  
  let traceId: string | undefined
  if (isGraphQLError(primaryError)) {
    if (typeof primaryError.traceId === "string") {
      traceId = primaryError.traceId
    } else if (
      typeof primaryError.extensions === "object" &&
      primaryError.extensions !== null &&
      "traceId" in primaryError.extensions &&
      typeof primaryError.extensions.traceId === "string"
    ) {
      traceId = primaryError.extensions.traceId
    }
  }
  
  const statusCode = getErrorStatus(error)
  
  // Extract request details
  let requestQuery: string | undefined
  let requestVariables: unknown
  if (hasRequest(error)) {
    if (typeof error.request?.query === "string") {
      requestQuery = error.request.query
    } else if (typeof error.request?.document === "string") {
      requestQuery = error.request.document
    }
    requestVariables = error.request?.variables
  }
  
  // Extract mutation/query name from query string for better context
  let operationName: string | null = null
  if (requestQuery) {
    const operationMatch = requestQuery.match(/(?:mutation|query)\s+(\w+)/i)
    if (operationMatch) {
      operationName = operationMatch[1]
    }
  }
  
  // Extract response headers
  const rawHeaders = getErrorHeaders(error)
  const responseHeaders = rawHeaders
    ? (rawHeaders instanceof Headers
        ? Object.fromEntries(rawHeaders.entries())
        : rawHeaders)
    : null
  
  // Process all errors with detailed information
  const processedErrors = allErrors.map((err, index) => {
    const errorInfo: {
      index: number
      message: string
      path?: unknown[]
      pathString?: string
      extensions?: { code?: unknown; traceId?: unknown; other?: Record<string, unknown> }
      traceId?: string
    } = {
      index: index + 1,
      message: isGraphQLError(err) && typeof err.message === "string" ? err.message : "Unknown error",
    }
    
    // Add path information if available (shows which field/argument caused the error)
    if (isGraphQLError(err) && Array.isArray(err.path) && err.path.length > 0) {
      errorInfo.path = err.path
      errorInfo.pathString = err.path.join(" → ")
    }
    
    // Add extensions if available (may contain error codes, validation details)
    if (isGraphQLError(err) && typeof err.extensions === "object" && err.extensions !== null) {
      const extensions = err.extensions
      const extensionsObj: { code?: unknown; traceId?: string; other?: Record<string, unknown> } = {}
      if ("code" in extensions) {
        extensionsObj.code = extensions.code
      }
      if ("traceId" in extensions && typeof extensions.traceId === "string") {
        extensionsObj.traceId = extensions.traceId
      }
      // Include all other extension fields
      const extensionEntries = Object.entries(extensions).filter(
        ([key]) => !["code", "traceId"].includes(key)
      )
      if (extensionEntries.length > 0) {
        extensionsObj.other = {}
        for (const [key, value] of extensionEntries) {
          extensionsObj.other[key] = value
        }
      }
      errorInfo.extensions = extensionsObj
    }
    
    // Add traceId if present at error level
    if (isGraphQLError(err) && typeof err.traceId === "string") {
      errorInfo.traceId = err.traceId
    }
    
    return errorInfo
  })
  
  // Build comprehensive error log
  const errorLog = {
    message: allErrors.length > 1 ? `${message} (${allErrors.length} errors)` : message,
    traceId,
    statusCode,
    operation: operationName || "Unknown",
    errors: processedErrors.length > 0 ? processedErrors : null,
    request: requestQuery || requestVariables ? {
      ...(requestQuery ? { query: requestQuery.trim() } : {}),
      ...(requestVariables ? { variables: requestVariables } : {}),
    } : undefined,
    response: hasResponse(error) && error.response && typeof error.response === "object" && "status" in error.response ? {
      status: "status" in error.response ? error.response.status : undefined,
      statusText: "statusText" in error.response ? error.response.statusText : undefined,
      headers: responseHeaders,
    } : undefined,
  }
  
  // Log full error details for debugging
  console.error(`[Railway GraphQL Error]:`, JSON.stringify(errorLog, null, 2))
  
  // Also log a concise summary for quick debugging
  if (processedErrors.length > 0) {
    const errorSummary = processedErrors.map((err) => {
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
  
  /**
   * Type guard to check if value is RequestOptions
   */
  function isRequestOptions(value: unknown): value is RequestOptions<object, unknown> {
    return typeof value === "object" && value !== null && "document" in value
  }

  /**
   * Type guard to check if value is a plain object record
   */
  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }

  // Create a proxy that intercepts request calls
  const proxiedClient = new Proxy(client, {
    get(target, prop) {
      if (prop === "request") {
        // Return a rate-limited version of request with global error handling
        // Let TypeScript infer the return type from the original request method
        return async function(
          documentOrOptions: unknown,
          ...args: unknown[]
        ) {
          await rateLimiter.acquire()
          try {
            // Handle both overloads: (document, ...args) and (options)
            if (isRequestOptions(documentOrOptions)) {
              // Options object format
              return await originalRequest(documentOrOptions)
            } else {
              // Document + variables format (string or other)
              // Handle variables and optional headers
              // TypeScript can't narrow RequestDocument from unknown, but we know it's not RequestOptions
              if (args.length === 0) {
                return await originalRequest(documentOrOptions as RequestDocument)
              } else if (args.length === 1) {
                const variables = isRecord(args[0]) ? args[0] : {}
                return await originalRequest(documentOrOptions as RequestDocument, variables)
              } else {
                const variables = isRecord(args[0]) ? args[0] : {}
                // HeadersInit is a union type that includes Headers, string[][], and Record<string, string>
                // We can't narrow it further, but we know args[1] should be HeadersInit at runtime
                if (typeof args[1] === "object" || typeof args[1] === "undefined") {
                  return await originalRequest(documentOrOptions as RequestDocument, variables, args[1] as HeadersInit)
                }
                return await originalRequest(documentOrOptions as RequestDocument, variables)
              }
            }
          } catch (error: unknown) {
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

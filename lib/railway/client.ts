import { GraphQLClient } from "graphql-request"
import type { RequestDocument, VariablesAndRequestHeadersArgs, RequestOptions } from "graphql-request"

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
        // Return a rate-limited version of request
        return async function<T = any, V extends object = object>(
          documentOrOptions: RequestDocument | RequestOptions<T, V>,
          ...variablesAndRequestHeaders: VariablesAndRequestHeadersArgs<V>
        ): Promise<T> {
          await rateLimiter.acquire()
          // Handle both overloads: (document, ...args) and (options)
          if (typeof documentOrOptions === "string" || "document" in documentOrOptions) {
            if ("document" in documentOrOptions) {
              // Options object format
              return originalRequest<T, V>(documentOrOptions as RequestOptions<T, V>)
            } else {
              // Document + variables format
              return originalRequest<T, V>(
                documentOrOptions as RequestDocument,
                ...variablesAndRequestHeaders
              )
            }
          } else {
            return originalRequest<T, V>(
              documentOrOptions as RequestDocument,
              ...variablesAndRequestHeaders
            )
          }
        }
      }
      return target[prop as keyof typeof target]
    },
  })

  return proxiedClient
}

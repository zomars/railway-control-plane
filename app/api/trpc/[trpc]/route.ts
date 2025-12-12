import { fetchRequestHandler } from "@trpc/server/adapters/fetch"
import { appRouter, createContext } from "@/server"
import { getGraphQLErrors, getErrorHeaders } from "@/lib/types/errors"

const handler = (req: Request) =>
  fetchRequestHandler({
    endpoint: "/api/trpc",
    req,
    router: appRouter,
    createContext,
    responseMeta({ type, errors }) {
      // Only set cache headers for successful queries (not mutations)
      const allOk = errors.length === 0;
      const isQuery = type === 'query';

      if (allOk && isQuery) {
        // Match React Query config: staleTime=20s, refetchInterval=30s
        // s-maxage: time response is considered fresh (20 seconds)
        // stale-while-revalidate: time stale data can be served while revalidating (1 second)
        return {
          headers: {
            'Cache-Control': 's-maxage=20, stale-while-revalidate=20',
          },
        };
      }
      
      // No cache for mutations or errors
      return {};
    },
    onError: ({ path, error }) => {
        // Log full error details including stack traces to server console
        // Stack traces are stripped from client responses via errorFormatter
        let errorDetails = error.message
        
        // Include stack trace if available (this is what we want in logs)
        if (error.stack) {
          errorDetails += `\n${error.stack}`
        }
        
        // Try to extract Railway API error message from nested structures
        const cause = error.cause
        if (cause && typeof cause === "object") {
          // GraphQL errors from graphql-request often have response.errors
          const errors = getGraphQLErrors(cause)
          if (errors.length > 0) {
            const firstError = errors[0]
            if (typeof firstError === "object" && firstError !== null && "message" in firstError && typeof firstError.message === "string") {
              errorDetails += ` | Railway API: ${firstError.message}`
            }
          }
          
          // Check for rate limit headers
          const headers = getErrorHeaders(cause)
          if (headers && typeof headers === "object" && !(headers instanceof Headers)) {
            const retryAfter = "retry-after" in headers ? headers["retry-after"] : undefined
            if (retryAfter !== undefined) {
              errorDetails += ` | Retry-After: ${String(retryAfter)}`
            }
          } else if (headers instanceof Headers) {
            const retryAfter = headers.get("retry-after")
            if (retryAfter) {
              errorDetails += ` | Retry-After: ${retryAfter}`
            }
          }
          
          // Check for any other error messages in the response
          if ("response" in cause && typeof cause.response === "object" && cause.response !== null && "data" in cause.response) {
            const responseData = cause.response.data
            try {
              const dataStr = JSON.stringify(responseData)
              if (dataStr && dataStr !== "{}" && !dataStr.includes(error.message)) {
                errorDetails += ` | Response: ${dataStr}`
              }
            } catch {
              // Ignore JSON stringify errors
            }
          }
          
          // Include cause stack trace if available
          if ("stack" in cause && typeof cause.stack === "string") {
            errorDetails += `\nCause stack: ${cause.stack}`
          }
        }
        
        // Also check error.data for tRPC-formatted errors (include full data with stacks for logging)
        if ("data" in error && typeof error.data === "object" && error.data !== null) {
          try {
            const dataStr = JSON.stringify(error.data, null, 2)
            if (dataStr && dataStr !== "{}" && !dataStr.includes(error.message)) {
              errorDetails += `\nError data:\n${dataStr}`
            }
          } catch {
            // Ignore JSON stringify errors
          }
        }
        
        console.error(
          `❌ tRPC failed on ${path ?? "<no-path>"}: ${errorDetails}`
        )
      },
  })

export { handler as GET, handler as POST }

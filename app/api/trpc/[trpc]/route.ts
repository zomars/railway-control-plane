import { fetchRequestHandler } from "@trpc/server/adapters/fetch"
import { appRouter, createContext } from "@/server"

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
        // stale-while-revalidate: time stale data can be served while revalidating (30 seconds)
        return {
          headers: {
            'Cache-Control': 's-maxage=20, stale-while-revalidate=30',
          },
        };
      }
      
      // No cache for mutations or errors
      return {};
    },
    onError: ({ path, error }) => {
        // Log full error details including stack traces to server console
        // Stack traces are stripped from client responses via errorFormatter
        // Cast to any to access data property which exists at runtime but may not be in types
        const errorWithData = error as any
        
        let errorDetails = error.message
        
        // Include stack trace if available (this is what we want in logs)
        if (error.stack) {
          errorDetails += `\n${error.stack}`
        }
        
        // Try to extract Railway API error message from nested structures
        const cause = error.cause as any
        if (cause) {
          // GraphQL errors from graphql-request often have response.errors
          if (cause.response?.errors?.[0]?.message) {
            errorDetails += ` | Railway API: ${cause.response.errors[0].message}`
          }
          // Check for rate limit headers
          if (cause.response?.headers?.["retry-after"]) {
            errorDetails += ` | Retry-After: ${cause.response.headers["retry-after"]}`
          }
          // Check for any other error messages in the response
          if (cause.response?.data) {
            const dataStr = JSON.stringify(cause.response.data)
            if (dataStr && dataStr !== "{}" && !dataStr.includes(error.message)) {
              errorDetails += ` | Response: ${dataStr}`
            }
          }
          
          // Include cause stack trace if available
          if (cause.stack) {
            errorDetails += `\nCause stack: ${cause.stack}`
          }
        }
        
        // Also check error.data for tRPC-formatted errors (include full data with stacks for logging)
        if (errorWithData.data && typeof errorWithData.data === "object") {
          const dataStr = JSON.stringify(errorWithData.data, null, 2)
          if (dataStr && dataStr !== "{}" && !dataStr.includes(error.message)) {
            errorDetails += `\nError data:\n${dataStr}`
          }
        }
        
        console.error(
          `❌ tRPC failed on ${path ?? "<no-path>"}: ${errorDetails}`
        )
      },
  })

export { handler as GET, handler as POST }

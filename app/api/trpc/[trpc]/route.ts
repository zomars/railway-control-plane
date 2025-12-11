import { fetchRequestHandler } from "@trpc/server/adapters/fetch"
import { appRouter, createContext } from "@/server"

const handler = (req: Request) =>
  fetchRequestHandler({
    endpoint: "/api/trpc",
    req,
    router: appRouter,
    createContext,
    onError:
      process.env.NODE_ENV === "development"
        ? ({ path, error }) => {
            // Extract detailed error information
            let errorDetails = error.message
            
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
            }
            
            // Also check error.data for tRPC-formatted errors
            if (error.data && typeof error.data === "object") {
              const dataStr = JSON.stringify(error.data)
              if (dataStr && dataStr !== "{}" && !dataStr.includes(error.message)) {
                errorDetails += ` | Data: ${dataStr}`
              }
            }
            
            console.error(
              `❌ tRPC failed on ${path ?? "<no-path>"}: ${errorDetails}`
            )
          }
        : undefined,
  })

export { handler as GET, handler as POST }

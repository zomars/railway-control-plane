"use client"

import type React from "react"

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { httpBatchLink } from "@trpc/client"
import { createTRPCReact } from "@trpc/react-query"
import { useState } from "react"
import { toast } from "sonner"
import type { AppRouter } from "@/server"
import { getErrorStatus, getErrorMessage, hasData, hasResponse, hasCause } from "@/lib/types/errors"

export const trpcReact = createTRPCReact<AppRouter>()

function getBaseUrl() {
  if (typeof window !== "undefined") return ""
  return `http://localhost:${process.env.PORT ?? 3000}`
}

/**
 * Check if an error is a rate limit error (429)
 * Handles various error formats from tRPC, GraphQL, and HTTP
 */
function isRateLimitError(error: unknown): boolean {
  if (!error) return false

  // Check status code from tRPC error (various possible locations)
  const status = getErrorStatus(error)
  if (status === 429) return true

  // Check error message (GraphQL errors often include "Code: 429" in message)
  const message = getErrorMessage(error).toLowerCase()
  if (message.includes("429") || message.includes("rate limit")) return true

  // Check nested error data structures
  if (hasData(error) && error.data && typeof error.data === "object") {
    const data = error.data
    if ("httpStatus" in data && data.httpStatus === 429) return true
    if ("status" in data && data.status === 429) return true
  }

  if (hasResponse(error) && error.response && typeof error.response === "object") {
    const response = error.response
    if ("status" in response && response.status === 429) return true
    if ("httpStatus" in response && response.httpStatus === 429) return true
  }

  if (hasCause(error) && typeof error.cause === "object" && error.cause !== null) {
    const causeStatus = getErrorStatus(error.cause)
    if (causeStatus === 429) return true
  }

  // Check GraphQL error extensions (GraphQL errors often have code in extensions)
  if (hasData(error) && error.data && typeof error.data === "object" && "extensions" in error.data) {
    const extensions = error.data.extensions
    if (typeof extensions === "object" && extensions !== null && "code" in extensions && extensions.code === 429) {
      return true
    }
  }

  // Deep check: stringify and search (last resort for nested structures)
  try {
    const errorString = JSON.stringify(error).toLowerCase()
    if (errorString.includes('"status":429') || errorString.includes('"code":429')) {
      return true
    }
  } catch {
    // Ignore JSON stringify errors
  }

  return false
}

/**
 * Custom retry function with exponential backoff for rate limits
 * Returns a number (delay in ms) for rate limits, or boolean for other errors
 * React Query v5 supports returning number for delay, but types may not reflect this
 */
function retryWithBackoff(failureCount: number, error: Error): boolean | number {
  // If it's a rate limit error, retry with exponential backoff
  if (isRateLimitError(error)) {
    // Exponential backoff: 2s, 4s, 8s (capped at 30s)
    const delay = Math.min(2000 * Math.pow(2, failureCount), 30000)
    console.log(
      `[Client] Rate limit hit (attempt ${failureCount + 1}), retrying in ${delay}ms...`,
    )
    // Return delay as number (React Query will wait this many ms before retrying)
    // But only retry up to 3 times for rate limits
    if (failureCount < 3) {
      return delay
    }
    return false // Stop retrying after 3 attempts
  }

  // For other errors, use default retry behavior (retry 3 times immediately)
  if (failureCount < 3) {
    return true
  }

  return false
}

export function TRPCProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Optimized for Hobby plan: 1,000 requests/hour, 10 requests/second
            refetchIntervalInBackground: false, // Don't poll in background
            refetchOnWindowFocus: true, // Refetch when window regains focus (user-initiated)
            // React Query v5 supports returning number from retry for delay, but types don't reflect this
            // This is a known library type limitation - runtime accepts number, types only allow boolean
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            retry: retryWithBackoff as any, // Custom retry with rate limit handling and exponential backoff
          },
          mutations: {
            retry: false, // Mutations should not retry on failure
            onError: (error: unknown) => {
              // Display error toast for all mutation errors
              const message = getErrorMessage(error)
              toast.error(message !== "Unknown error" ? message : "An error occurred")
            },
          },
        },
      }),
  )
  const [trpcClient] = useState(() =>
    trpcReact.createClient({
      links: [
        httpBatchLink({
          url: `${getBaseUrl()}/api/trpc`,
        }),
      ],
    }),
  )

  return (
    <trpcReact.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpcReact.Provider>
  )
}

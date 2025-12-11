"use client"

import type React from "react"

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { httpBatchLink } from "@trpc/client"
import { createTRPCReact } from "@trpc/react-query"
import { useState } from "react"
import { toast } from "sonner"
import type { AppRouter } from "@/server"

export const trpcReact = createTRPCReact<AppRouter>()

function getBaseUrl() {
  if (typeof window !== "undefined") return ""
  return `http://localhost:${process.env.PORT ?? 3000}`
}

/**
 * Check if an error is a rate limit error (429)
 * Handles various error formats from tRPC, GraphQL, and HTTP
 */
function isRateLimitError(error: any): boolean {
  if (!error) return false

  // Check status code from tRPC error (various possible locations)
  const status =
    error?.data?.httpStatus ||
    error?.data?.status ||
    error?.status ||
    error?.code ||
    error?.response?.status ||
    error?.response?.httpStatus

  if (status === 429) return true

  // Check error message (GraphQL errors often include "Code: 429" in message)
  const message = String(error?.message || "").toLowerCase()
  if (message.includes("429") || message.includes("rate limit")) return true

  // Check nested error data structures
  const errorData = error?.data || error?.response || error?.cause
  if (errorData?.httpStatus === 429 || errorData?.status === 429) return true

  // Check GraphQL error extensions (GraphQL errors often have code in extensions)
  const extensions = error?.extensions || error?.data?.extensions
  if (extensions?.code === 429) return true

  // Check if error is a GraphQL error with 429 in the response
  // GraphQL errors from graphql-request often have response.status
  if (error?.response?.status === 429) return true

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
 */
function retryWithBackoff(failureCount: number, error: any): boolean | number {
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
            staleTime: 20000, // Consider data stale after 20 seconds (reduces unnecessary refetches)
            refetchInterval: 30000, // Poll every 30 seconds when tab is visible (120 requests/hour per user)
            refetchIntervalInBackground: false, // Don't poll in background
            refetchOnWindowFocus: true, // Refetch when window regains focus (user-initiated)
            // @ts-expect-error - React Query v5 supports returning number from retry for delay, but types may not reflect this
            retry: retryWithBackoff, // Custom retry with rate limit handling and exponential backoff
          },
          mutations: {
            // @ts-expect-error - React Query v5 supports returning number from retry for delay, but types may not reflect this
            retry: retryWithBackoff, // Also handle rate limits in mutations with exponential backoff
            onError: (error: any) => {
              // Display error toast for all mutation errors
              toast.error(error?.message || "An error occurred")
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

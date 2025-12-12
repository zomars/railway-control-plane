import { initTRPC } from "@trpc/server"
import { RailwayServiceManager } from "@/lib/railway/service-manager"

export const createContext = async () => {
  return {
    railway: new RailwayServiceManager(),
  }
}

type Context = Awaited<ReturnType<typeof createContext>>

/**
 * Recursively removes stack traces from error data to prevent them
 * from being sent to the browser. Stack traces should only appear in server logs.
 */
function removeStackTraces(obj: unknown): unknown {
  if (obj === null || obj === undefined) {
    return obj
  }

  if (Array.isArray(obj)) {
    return obj.map(removeStackTraces)
  }

  if (typeof obj === "object") {
    const sanitized: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
      // Skip stack properties
      if (key === "stack") {
        continue
      }
      sanitized[key] = removeStackTraces(value)
    }
    return sanitized
  }

  return obj
}

const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error }) {
    // Remove stack traces from error data before sending to client
    // shape.data contains the error data that will be sent to the client
    const sanitizedData = shape.data ? removeStackTraces(shape.data) : undefined

    return {
      ...shape,
      data: sanitizedData,
    }
  },
})

export const router = t.router
export const publicProcedure = t.procedure

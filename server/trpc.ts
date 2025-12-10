import { initTRPC } from "@trpc/server"
import { prisma } from "@/lib/db"
import { RailwayServiceManager } from "@/lib/railway/service-manager"

export const createContext = async () => {
  return {
    prisma,
    railway: new RailwayServiceManager(),
  }
}

type Context = Awaited<ReturnType<typeof createContext>>

const t = initTRPC.context<Context>().create()

export const router = t.router
export const publicProcedure = t.procedure

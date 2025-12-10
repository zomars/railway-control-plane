import { z } from "zod"
import { router, publicProcedure } from "../trpc"
import { ServiceState } from "@prisma/client"
import { TRPCError } from "@trpc/server"

export const servicesRouter = router({
  list: publicProcedure.query(async ({ ctx }) => {
    return ctx.prisma.serviceRegistry.findMany({
      orderBy: { name: "asc" },
    })
  }),

  sync: publicProcedure.mutation(async ({ ctx }) => {
    console.log("[v0] Starting service sync with Railway")

    const railwayServices = await ctx.railway.syncAllServices()

    // Upsert each service
    for (const service of railwayServices) {
      const latestDeployment = service.deployments.edges[0]?.node

      let state: ServiceState = ServiceState.UNKNOWN
      if (latestDeployment) {
        switch (latestDeployment.status) {
          case "SUCCESS":
            state = ServiceState.ACTIVE
            break
          case "FAILED":
            state = ServiceState.ERROR
            break
          case "BUILDING":
          case "DEPLOYING":
            state = ServiceState.BOOTING
            break
          default:
            state = ServiceState.UNKNOWN
        }
      }

      await ctx.prisma.serviceRegistry.upsert({
        where: { railwayServiceId: service.id },
        create: {
          railwayServiceId: service.id,
          name: service.name,
          state,
          lastSyncedAt: new Date(),
        },
        update: {
          name: service.name,
          state,
          lastSyncedAt: new Date(),
        },
      })
    }

    console.log("[v0] Sync completed")
    return { synced: railwayServices.length }
  }),

  start: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    // FSM: Check current state
    const service = await ctx.prisma.serviceRegistry.findUnique({
      where: { id: input.id },
    })

    if (!service) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" })
    }

    if (service.isLocked) {
      throw new TRPCError({ code: "CONFLICT", message: "Service is locked" })
    }

    if (service.state !== ServiceState.STOPPED && service.state !== ServiceState.ERROR) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Cannot start service in ${service.state} state`,
      })
    }

    // Lock and transition to BOOTING
    await ctx.prisma.serviceRegistry.update({
      where: { id: input.id },
      data: {
        state: ServiceState.BOOTING,
        isLocked: true,
      },
    })

    // Call Railway API
    try {
      await ctx.railway.startService(service.railwayServiceId)
    } catch (error) {
      // Rollback on failure
      await ctx.prisma.serviceRegistry.update({
        where: { id: input.id },
        data: {
          state: ServiceState.ERROR,
          isLocked: false,
        },
      })
      throw error
    }

    return { success: true }
  }),

  stop: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const service = await ctx.prisma.serviceRegistry.findUnique({
      where: { id: input.id },
    })

    if (!service) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" })
    }

    if (service.isLocked) {
      throw new TRPCError({ code: "CONFLICT", message: "Service is locked" })
    }

    if (service.state !== ServiceState.ACTIVE) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Cannot stop service in ${service.state} state`,
      })
    }

    // Get current deployment
    const status = await ctx.railway.getServiceStatus(service.railwayServiceId)

    if (!status) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No active deployment found" })
    }

    // Lock and transition to STOPPING
    await ctx.prisma.serviceRegistry.update({
      where: { id: input.id },
      data: {
        state: ServiceState.STOPPING,
        isLocked: true,
      },
    })

    // Call Railway API
    try {
      await ctx.railway.stopService(service.railwayServiceId, status.id)
    } catch (error) {
      await ctx.prisma.serviceRegistry.update({
        where: { id: input.id },
        data: {
          state: ServiceState.ERROR,
          isLocked: false,
        },
      })
      throw error
    }

    return { success: true }
  }),
})

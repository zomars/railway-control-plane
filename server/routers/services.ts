import { z } from "zod"
import { router, publicProcedure } from "../trpc"
import { ServiceStatus, NetworkingType } from "@prisma/client"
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
    const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
    const railwayProjectId = process.env.RAILWAY_PROJECT_ID || null

    // Upsert each service
    for (const service of railwayServices) {
      const latestDeployment = service.deployments.edges[0]?.node

      let status: ServiceStatus = ServiceStatus.STOPPED
      let lastDeploymentId: string | null = null

      if (latestDeployment) {
        lastDeploymentId = latestDeployment.id
        switch (latestDeployment.status) {
          case "SUCCESS":
            status = ServiceStatus.ACTIVE
            break
          case "FAILED":
          case "CRASHED":
            status = ServiceStatus.ERROR
            break
          case "BUILDING":
          case "DEPLOYING":
            status = ServiceStatus.BOOTING
            break
          case "REMOVED":
            status = ServiceStatus.STOPPED
            break
          default:
            status = ServiceStatus.STOPPED
        }
      }

      await ctx.prisma.serviceRegistry.upsert({
        where: { railwayServiceId: service.id },
        create: {
          railwayServiceId: service.id,
          name: service.name,
          status,
          railwayProjectId,
          railwayEnvId,
          lastDeploymentId,
          networkingType: NetworkingType.PRIVATE_MESH,
          lastSyncedAt: new Date(),
        },
        update: {
          name: service.name,
          status,
          lastDeploymentId,
          lastSyncedAt: new Date(),
        },
      })
    }

    // Handle orphans
    const activeRailwayServiceIds = railwayServices.map((s) => s.id)
    
    await ctx.prisma.serviceRegistry.updateMany({
      where: {
        railwayServiceId: {
          notIn: activeRailwayServiceIds,
        },
        status: {
          not: ServiceStatus.ORPHANED,
        },
      },
      data: {
        status: ServiceStatus.ORPHANED,
      },
    })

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

    if (service.status !== ServiceStatus.STOPPED && service.status !== ServiceStatus.ERROR) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Cannot start service in ${service.status} state`,
      })
    }

    // Lock and transition to BOOTING
    await ctx.prisma.serviceRegistry.update({
      where: { id: input.id },
      data: {
        status: ServiceStatus.BOOTING,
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
          status: ServiceStatus.ERROR,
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

    if (service.status !== ServiceStatus.ACTIVE) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Cannot stop service in ${service.status} state`,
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
        status: ServiceStatus.STOPPING,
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
          status: ServiceStatus.ERROR,
          isLocked: false,
        },
      })
      throw error
    }

    return { success: true }
  }),
})

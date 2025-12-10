import { z } from "zod"
import { router, publicProcedure } from "../trpc"
import { ServiceStatus, NetworkingType, ServiceType } from "@prisma/client"
import { TRPCError } from "@trpc/server"

/**
 * Get protected service IDs from environment variables
 * Supports RAILWAY_PROTECTED_SERVICE_IDS (comma-separated) and RAILWAY_SERVICE_ID (single, for backward compatibility)
 */
function getProtectedServiceIds(): Set<string> {
  const ids = new Set<string>()

  // Check for comma-separated list of protected service IDs
  const protectedIdsEnv = process.env.RAILWAY_PROTECTED_SERVICE_IDS
  if (protectedIdsEnv) {
    protectedIdsEnv
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0)
      .forEach((id) => ids.add(id))
  }

  // Also include RAILWAY_SERVICE_ID for backward compatibility
  const serviceId = process.env.RAILWAY_SERVICE_ID
  if (serviceId) {
    ids.add(serviceId.trim())
  }

  return ids
}

export const servicesRouter = router({
  list: publicProcedure.query(async ({ ctx }) => {
    const services = await ctx.prisma.serviceRegistry.findMany({
      orderBy: { name: "asc" },
    })

    // Pull live data from Railway to avoid duplicating state in Postgres
    const railwayServices = await ctx.railway.syncAllServices()
    const railwayMap = new Map(railwayServices.map((svc) => [svc.id, svc]))
    const protectedServiceIds = getProtectedServiceIds()
    const controlPlaneProjectId = process.env.RAILWAY_PROJECT_ID

    return services.map((service) => {
      const remote = service.railwayServiceId ? railwayMap.get(service.railwayServiceId) : undefined
      const latestDeployment = remote?.deployments.edges[0]?.node
      const lastDeploymentStatus = latestDeployment?.status ?? null
      const lastDeploymentUpdatedAt = latestDeployment?.updatedAt ?? latestDeployment?.createdAt ?? null
      const lastDeploymentUrl = latestDeployment?.url ?? null
      const lastDeploymentEnv = latestDeployment?.environmentId ?? null

      const isControlPlane =
        !!service.railwayServiceId && protectedServiceIds.has(service.railwayServiceId)

      const isProtected =
        (!!service.railwayServiceId && protectedServiceIds.has(service.railwayServiceId)) ||
        protectedServiceIds.has(service.id)

      const projectContext =
        remote?.projectId && controlPlaneProjectId
          ? remote.projectId === controlPlaneProjectId
            ? "Same Project (Local)"
            : "External (Remote)"
          : null

      return {
        id: service.id,
        name: service.name,
        image: service.image,
        port: service.port,
        envVars: service.envVars,
        type: service.type,
        railwayServiceId: service.railwayServiceId,
        railwayEnvId: service.railwayEnvId,
        status: service.status,
        networkingType: service.networkingType,
        isControlPlane,
        isProtected,
        lastDeploymentStatus,
        lastDeploymentUpdatedAt,
        lastDeploymentUrl,
        lastDeploymentEnv,
        remoteCreatedAt: remote?.createdAt ?? null,
        remoteUpdatedAt: remote?.updatedAt ?? null,
        projectContext,
      }
    })
  }),

  create: publicProcedure
    .input(z.object({
        serviceLabel: z.string(),
        image: z.string(),
        port: z.number().default(80),
        envVars: z.string().optional(),
        type: z.enum(["WORKER", "JOB"]),
    }))
    .mutation(async ({ ctx, input }) => {
        let envVarsJson = {};
        if (input.envVars) {
            try {
                envVarsJson = JSON.parse(input.envVars);
            } catch (e) {
                // Ignore parse error, treat as empty
            }
        }
        
        const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env";

        return ctx.prisma.serviceRegistry.create({
            data: {
                name: input.serviceLabel,
                image: input.image,
                port: input.port,
                envVars: envVarsJson,
                type: input.type as ServiceType,
                railwayEnvId,
                status: ServiceStatus.STOPPED,
                networkingType: NetworkingType.PRIVATE_MESH,
            }
        })
    }),

  sync: publicProcedure.mutation(async ({ ctx }) => {
    console.log("[v0] Starting service sync with Railway")

    try {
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

      // Handle orphans by hard-deleting services no longer present in Railway
      const protectedServiceIds = getProtectedServiceIds()
      const activeRailwayServiceIds = railwayServices.map((s) => s.id)

      // Ensure we never delete protected services even if they fail to appear in the listing
      protectedServiceIds.forEach((protectedId) => {
        if (!activeRailwayServiceIds.includes(protectedId)) {
          activeRailwayServiceIds.push(protectedId)
        }
      })

      const orphanedDeleted = await ctx.prisma.serviceRegistry.deleteMany({
        where: {
          railwayServiceId: {
            notIn: activeRailwayServiceIds,
            not: null, // Only remove records that were previously linked to Railway
          },
        },
      })

      console.log(`[v0] Sync completed; removed ${orphanedDeleted.count} orphaned services`)
      return { synced: railwayServices.length, removed: orphanedDeleted.count }
    } catch (error) {
      console.error("[v0] Sync failed FATALLY:", error)
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Sync failed: ${(error as Error).message}`,
        cause: error,
      })
    }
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

    if (service.status !== ServiceStatus.STOPPED && service.status !== ServiceStatus.ERROR && service.status !== ServiceStatus.ORPHANED && service.status !== ServiceStatus.COMPLETED) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Cannot start service in ${service.status} state`,
      })
    }

    // CASE 1: Provisioning (New Service)
    if (!service.railwayServiceId) {
      console.log("[v0] Provisioning new service:", service.name)
      
      // Lock and transition to PROVISIONING
      await ctx.prisma.serviceRegistry.update({
        where: { id: input.id },
        data: {
          status: ServiceStatus.PROVISIONING,
          isLocked: true,
        },
      })

      try {
        const projectId = service.railwayProjectId || process.env.RAILWAY_PROJECT_ID
        if (!projectId) {
           throw new Error("Project ID is required for provisioning")
        }

        let railwayServiceId: string

        // 1. Reuse existing Railway service if present (avoid name collision)
        const existing = await ctx.railway.findServiceByName(service.name)
        if (existing) {
          console.log("[v0] Found existing Railway service, reusing:", existing.id)
          railwayServiceId = existing.id
          
          // If service exists but image is provided, ensure it's connected
          if (service.image) {
            try {
              await ctx.railway.connectImageSource(railwayServiceId, service.image, service.railwayEnvId)
            } catch (error: any) {
              // If image connection fails, we should still try during deploy
              // but log the error so it's visible
              console.warn("[v0] Could not connect image to existing service, will try during deploy:", error)
              // Don't throw here - let deployService handle it with better error messages
            }
          }
        } else {
          // Create service without source first, then connect image if provided
          railwayServiceId = await ctx.railway.createService(
            service.name, 
            projectId, 
            service.image || undefined,
            service.railwayEnvId
          )
        }

        // 2. Upsert Variables
        if (service.envVars && typeof service.envVars === 'object') {
           // Cast JSON to Record<string, string>
           const variables = service.envVars as Record<string, string>
           await ctx.railway.upsertVariables(railwayServiceId, service.railwayEnvId, variables)
        }

        // 3. Deploy (only if image is provided and service was created without source)
        if (service.image) {
            await ctx.railway.deployService(railwayServiceId, service.image, service.railwayEnvId)
        } else {
            console.warn("[v0] No image specified for provisioning, skipping deploy trigger")
        }

        // Update DB with real ID and set to BOOTING (since deploy triggered)
        await ctx.prisma.serviceRegistry.update({
          where: { id: input.id },
          data: {
            railwayServiceId,
            status: ServiceStatus.BOOTING,
            isLocked: true, // Keep locked until webhook confirms
          },
        })

      } catch (error) {
         console.error("[v0] Provisioning failed:", error)
         await ctx.prisma.serviceRegistry.update({
            where: { id: input.id },
            data: {
               status: ServiceStatus.ERROR,
               isLocked: false
            }
         })
         throw error
      }

      return { success: true, message: "Service provisioned and booting" }
    }

    // CASE 2: Existing Service (Redeploy)
    console.log("[v0] Starting existing service:", service.name)

    // Lock and transition to BOOTING
    await ctx.prisma.serviceRegistry.update({
      where: { id: input.id },
      data: {
        status: ServiceStatus.BOOTING,
        isLocked: true,
      },
    })

    try {
      // Check if image changed? 
      // For now, simpler logic: If it exists, just redeploy. 
      // If we wanted to update image, we'd need to compare and use deployService.
      // Assuming 'start' means 'redeployment' for existing services as per Brief.
      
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

    if (!service.railwayServiceId) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Service not provisioned yet" })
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

    const deploymentId =
      service.lastDeploymentId ??
      (await ctx.railway.getServiceStatus(service.railwayServiceId))?.id ??
      null

    if (!deploymentId) {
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
      await ctx.railway.stopService(service.railwayServiceId, deploymentId)
      await ctx.prisma.serviceRegistry.update({
        where: { id: input.id },
        data: {
          status: ServiceStatus.STOPPED,
          isLocked: false,
          lastDeploymentId: null,
        },
      })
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

  remove: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const service = await ctx.prisma.serviceRegistry.findUnique({
      where: { id: input.id },
    })

    if (!service) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" })
    }

    if (!service.railwayServiceId) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Service not provisioned yet" })
    }

    if (service.isLocked) {
      throw new TRPCError({ code: "CONFLICT", message: "Service is locked" })
    }

    if (service.status !== ServiceStatus.ACTIVE && service.status !== ServiceStatus.BOOTING) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Cannot remove deployment in ${service.status} state`,
      })
    }

    const deploymentId =
      service.lastDeploymentId ??
      (await ctx.railway.getServiceStatus(service.railwayServiceId))?.id ??
      null

    if (!deploymentId) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No active deployment found" })
    }

    await ctx.prisma.serviceRegistry.update({
      where: { id: input.id },
      data: {
        isLocked: true,
      },
    })

    try {
      await ctx.railway.removeDeployment(service.railwayServiceId, deploymentId)
      await ctx.prisma.serviceRegistry.update({
        where: { id: input.id },
        data: {
          status: ServiceStatus.STOPPED,
          isLocked: false,
          lastDeploymentId: null,
        },
      })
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

  delete: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const service = await ctx.prisma.serviceRegistry.findUnique({
      where: { id: input.id },
    })

    if (!service) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" })
    }

    // Prevent deleting protected services
    const protectedServiceIds = getProtectedServiceIds()
    if (service.railwayServiceId && protectedServiceIds.has(service.railwayServiceId)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Cannot delete a protected service",
      })
    }

    // Allow deletion even if locked - deletion is a cleanup operation
    // If service is locked, log a warning but proceed
    if (service.isLocked) {
      console.warn(`[v0] Deleting locked service ${service.id} (${service.name}) - this may indicate a stuck operation`)
    }

    // If service is provisioned in Railway, delete it there first
    if (service.railwayServiceId) {
      try {
        await ctx.railway.deleteService(service.railwayServiceId)
      } catch (error) {
        // If Railway deletion fails, we still want to delete from DB
        // Log the error but continue with DB deletion
        console.error(`[v0] Failed to delete service from Railway, continuing with DB deletion:`, error)
      }
    }

    // Delete from database
    await ctx.prisma.serviceRegistry.delete({
      where: { id: input.id },
    })

    return { success: true }
  }),
})

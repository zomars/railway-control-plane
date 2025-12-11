import { z } from "zod"
import { router, publicProcedure } from "../trpc"
import { TRPCError } from "@trpc/server"
import { railwayCache } from "@/lib/railway/cache"
import { operationLocks } from "@/lib/railway/locks"

/**
 * Get protected service IDs from environment variables
 * Supports RAILWAY_PROTECTED_SERVICE_IDS (comma-separated)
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

  return ids
}

/**
 * Map Railway deployment status to a simple status string
 */
function mapDeploymentStatus(status: string | null | undefined): string {
  if (!status) return "STOPPED"
  
  switch (status) {
    case "SUCCESS":
      return "ACTIVE"
    case "FAILED":
    case "CRASHED":
      return "ERROR"
    case "BUILDING":
    case "DEPLOYING":
      return "BOOTING"
    case "REMOVED":
      return "STOPPED"
    case "FINISHED":
    case "COMPLETED":
      return "COMPLETED"
    default:
      return "STOPPED"
  }
}

export const servicesRouter = router({
  list: publicProcedure.query(async ({ ctx }) => {
    // Use cached Railway services with stale-while-revalidate
    const projectId = process.env.RAILWAY_PROJECT_ID || "default"
    const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
    
    // Optimized cache TTLs for Hobby plan: 1,000 requests/hour, 10 requests/second
    // Longer TTLs reduce API calls while still keeping data reasonably fresh
    const railwayServices = await railwayCache.get(
      `services:${projectId}`,
      () => ctx.railway.listServices(),
      30000, // 30 second cache (balances freshness with rate limits)
    )

    const protectedServiceIds = getProtectedServiceIds()
    const controlPlaneProjectId = process.env.RAILWAY_PROJECT_ID

    // Enrich each service with source
    const enrichedServices = railwayServices.map((service) => {
      const latestDeployment = service.deployments.edges[0]?.node
      const deploymentStatus = latestDeployment?.status ?? null
      const status = mapDeploymentStatus(deploymentStatus)

      // Source is now included in service from listServices
      const source = service.source

      const isControlPlane = protectedServiceIds.has(service.id)
      const isProtected = isControlPlane

      const projectContext =
        service.projectId && controlPlaneProjectId
          ? service.projectId === controlPlaneProjectId
            ? "Same Project (Local)"
            : "External (Remote)"
          : null

      // Extract image from source
      const image = source?.image ?? null

      return {
        id: service.id, // Use Railway service ID as the identifier
        name: service.name,
        image,
        railwayServiceId: service.id,
        railwayEnvId,
        status,
        isControlPlane,
        isProtected,
        lastDeploymentStatus: deploymentStatus,
        lastDeploymentId: latestDeployment?.id ?? null,
        lastDeploymentUpdatedAt: latestDeployment?.updatedAt ?? latestDeployment?.createdAt ?? null,
        lastDeploymentUrl: latestDeployment?.url ?? null,
        lastDeploymentEnv: latestDeployment?.environmentId ?? null,
        remoteCreatedAt: service.createdAt ?? null,
        remoteUpdatedAt: service.updatedAt ?? null,
        projectContext,
      }
    })

    // Sort by name
    return enrichedServices.sort((a, b) => a.name.localeCompare(b.name))
  }),

  create: publicProcedure
    .input(
      z.object({
        image: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      /**
       * Generate a service name from Docker image URL
       * Handles formats like: ghcr.io/org/app:tag, nginx:latest, docker.io/library/nginx:latest
       * Extracts the image name (last segment before tag) and sanitizes it
       */
      function generateServiceName(imageUrl: string): string {
        // Remove tag if present (everything after the last colon that's not part of a port)
        let imageWithoutTag = imageUrl
        const lastColonIndex = imageUrl.lastIndexOf(":")
        if (lastColonIndex > 0) {
          // Check if it's likely a tag (not a port number)
          const afterColon = imageUrl.substring(lastColonIndex + 1)
          if (!/^\d+$/.test(afterColon)) {
            // It's a tag, remove it
            imageWithoutTag = imageUrl.substring(0, lastColonIndex)
          }
        }

        // Extract the last segment (image name)
        // e.g., "ghcr.io/org/app" -> "app", "nginx" -> "nginx"
        const parts = imageWithoutTag.split("/")
        const imageName = parts[parts.length - 1]

        // Sanitize: lowercase, alphanumeric + hyphens only
        const sanitized = imageName
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "")

        // Ensure it's not empty and has a reasonable length
        if (!sanitized || sanitized.length === 0) {
          return "container"
        }

        // Limit length to reasonable Railway service name length
        return sanitized.substring(0, 63)
      }

      const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
      const projectId = process.env.RAILWAY_PROJECT_ID
      if (!projectId) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "RAILWAY_PROJECT_ID is required",
        })
      }

      // Generate service name from image URL
      const serviceName = generateServiceName(input.image)

      // Check if service with this name already exists
      const existing = await ctx.railway.findServiceByName(serviceName)
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Service with name "${serviceName}" already exists`,
        })
      }

      // Create Railway service
      const railwayServiceId = await ctx.railway.createService(
        serviceName,
        projectId,
        input.image,
        railwayEnvId,
      )

      // Invalidate cache
      railwayCache.invalidatePattern(`services:${projectId}`)
      railwayCache.invalidatePattern(`variables:${projectId}:${railwayEnvId}`)

      return {
        id: railwayServiceId,
        railwayServiceId,
        name: serviceName,
        image: input.image,
        port: 80,
        envVars: {},
      }
    }),

  start: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const railwayServiceId = input.id
      const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
      const projectId = process.env.RAILWAY_PROJECT_ID || "default"

      // Check lock
      if (operationLocks.isLocked(railwayServiceId, "start")) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Service operation already in progress",
        })
      }

      // Acquire lock
      if (!operationLocks.acquire(railwayServiceId, "start")) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Service operation already in progress",
        })
      }

      try {
        await ctx.railway.startService(railwayServiceId, railwayEnvId)

        // Invalidate cache
        railwayCache.invalidatePattern(`service:${railwayServiceId}`)
        railwayCache.invalidatePattern("services:")
        railwayCache.invalidatePattern(`variables:${projectId}`)

        return { success: true }
      } catch (error) {
        operationLocks.release(railwayServiceId, "start")
        throw error
      }
    }),

  deploy: publicProcedure
    .input(z.object({ 
      id: z.string(),
      image: z.string().optional()
    }))
    .mutation(async ({ ctx, input }) => {
      const railwayServiceId = input.id
      const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
      const projectId = process.env.RAILWAY_PROJECT_ID || "default"

      // Check lock
      if (operationLocks.isLocked(railwayServiceId, "deploy")) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Service operation already in progress",
        })
      }

      // Acquire lock
      if (!operationLocks.acquire(railwayServiceId, "deploy")) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Service operation already in progress",
        })
      }

      try {
        let image = input.image

        // If image not provided, get it from service details
        if (!image) {
          const details = await ctx.railway.getServiceDetails(railwayServiceId, railwayEnvId)
          
          // Check if source exists and has an image configured
          if (!details?.source) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "Service has no source configured. Cannot deploy.",
            })
          }
          
          // For IMAGE type sources, the image field should be present
          if (details.source.type === "IMAGE" && !details.source.image) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "Service has no image source configured. Cannot deploy.",
            })
          }
          
          // If source exists but image is missing, check if it's a different source type
          if (!details.source.image) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Service source type "${details.source.type}" does not have an image configured. Cannot deploy.`,
            })
          }

          image = details.source.image
        }

        await ctx.railway.deployService(railwayServiceId, image, railwayEnvId)

        // Invalidate cache
        railwayCache.invalidatePattern(`service:${railwayServiceId}`)
        railwayCache.invalidatePattern("services:")
        railwayCache.invalidatePattern(`variables:${projectId}:${railwayEnvId}`)

        return { success: true }
      } catch (error) {
        operationLocks.release(railwayServiceId, "deploy")
        throw error
      }
    }),

  stop: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const railwayServiceId = input.id
      const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
      const projectId = process.env.RAILWAY_PROJECT_ID || "default"

      // Check lock
      if (operationLocks.isLocked(railwayServiceId, "stop")) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Service operation already in progress",
        })
      }

      // Acquire lock
      if (!operationLocks.acquire(railwayServiceId, "stop")) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Service operation already in progress",
        })
      }

      try {
        // Try to get deployment ID from cached service list first (avoids unnecessary getServiceDetails call)
        let deploymentId: string | null = null
        
        // Get cached Railway services (raw data from Railway API)
        const cachedServices = await railwayCache.get(
          `services:${projectId}`,
          () => ctx.railway.listServices(),
          30000,
        )
        
        const cachedService = cachedServices.find(svc => svc.id === railwayServiceId)
        if (cachedService) {
          // Extract deployment ID from cached service data
          const latestDeployment = cachedService.deployments.edges[0]?.node
          const activeStatuses = ["SUCCESS", "BUILDING", "DEPLOYING"]
          
          if (latestDeployment && 
              latestDeployment.environmentId === railwayEnvId &&
              activeStatuses.includes(latestDeployment.status)) {
            // Use deployment ID from cached list if service is active
            deploymentId = latestDeployment.id
          }
        }

        // Fall back to getServiceDetails if deployment ID not available in cache
        if (!deploymentId) {
          const details = await ctx.railway.getServiceDetails(railwayServiceId, railwayEnvId)

          if (!details) {
            operationLocks.release(railwayServiceId, "stop")
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "Service not found",
            })
          }

          // Find active deployment
          const activeStatuses = ["SUCCESS", "BUILDING", "DEPLOYING"]
          const activeDeployment = details.service.deployments.edges
            .map(edge => edge.node)
            .find(deployment => 
              deployment.environmentId === railwayEnvId && 
              activeStatuses.includes(deployment.status)
            )

          if (!activeDeployment) {
            operationLocks.release(railwayServiceId, "stop")
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: "No active deployment found",
            })
          }

          deploymentId = activeDeployment.id
        }

        if (!deploymentId) {
          operationLocks.release(railwayServiceId, "stop")
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "No active deployment found",
          })
        }

        // Remove deployment (works for both ACTIVE and BOOTING states)
        await ctx.railway.stopService(railwayServiceId, deploymentId)

        // Invalidate cache
        railwayCache.invalidatePattern(`service:${railwayServiceId}`)
        railwayCache.invalidatePattern("services:")
        railwayCache.invalidatePattern(`variables:${projectId}:${railwayEnvId}`)

        return { success: true }
      } catch (error) {
        operationLocks.release(railwayServiceId, "stop")
        throw error
      }
    }),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const railwayServiceId = input.id
      const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
      const projectId = process.env.RAILWAY_PROJECT_ID || "default"

      // Prevent deleting protected services
      const protectedServiceIds = getProtectedServiceIds()
      if (protectedServiceIds.has(railwayServiceId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Cannot delete a protected service",
        })
      }

      // Delete from Railway
      await ctx.railway.deleteService(railwayServiceId)

      // Invalidate cache
      railwayCache.invalidatePattern(`service:${railwayServiceId}`)
      railwayCache.invalidatePattern("services:")

      return { success: true }
    }),
})

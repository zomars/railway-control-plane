import { z } from "zod"
import { router, publicProcedure } from "../trpc"
import { TRPCError } from "@trpc/server"
import { operationLocks } from "@/lib/railway/locks"
import { createServiceSchema } from "./services.validation"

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
    const projectId = process.env.RAILWAY_PROJECT_ID || "default"
    const railwayEnvId = process.env.RAILWAY_ENVIRONMENT_ID || "local-env"
    
    const railwayServices = await ctx.railway.listServices()

    const protectedServiceIds = getProtectedServiceIds()
    const controlPlaneProjectId = process.env.RAILWAY_PROJECT_ID

    // Enrich each service with source
    const enrichedServices = railwayServices.map((service) => {
      const latestDeployment = service.deployments.edges[0]?.node
      const deploymentStatus = latestDeployment?.status ?? null
      let status = mapDeploymentStatus(deploymentStatus)
      
      // Override status to "BOOTING" when lastDeploymentStatus is "INITIALIZING"
      if (deploymentStatus === "INITIALIZING") {
        status = "BOOTING"
      }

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
    .input(createServiceSchema)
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

      // Generate service name from image URL (input.image is already validated by Zod)
      const serviceName = generateServiceName(input.image)

      // Check if service with this name already exists
      const existing = await ctx.railway.findServiceByName(serviceName)
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Service with name "${serviceName}" already exists`,
        })
      }

      /**
       * Normalize image reference for Railway API
       * Railway requires fully qualified image names for single-part Docker Hub images
       * Converts "busybox" -> "docker.io/library/busybox:latest"
       * Converts "busybox:latest" -> "docker.io/library/busybox:latest"
       * Other formats are preserved as-is
       */
      function normalizeImageForRailway(image: string): string {
        const parts = image.split("/")
        
        // Extract tag if present
        // Tags are always after the last slash (in the image name portion)
        // Ports are only in the registry portion (before the first slash)
        let tag = "latest"
        let imageWithoutTag = image
        let tagWasExtracted = false
        
        if (parts.length > 1) {
          // Has registry: check if colon is in registry (port) or image (tag)
          const registryPart = parts[0]
          const imagePart = parts.slice(1).join("/")
          
          if (registryPart.includes(":")) {
            // Colon in registry = port, not tag
            // Check if image part has a tag
            const imageColonIndex = imagePart.lastIndexOf(":")
            if (imageColonIndex > 0) {
              tag = imagePart.substring(imageColonIndex + 1)
              const imageNameOnly = imagePart.substring(0, imageColonIndex)
              imageWithoutTag = `${registryPart}/${imageNameOnly}`
              tagWasExtracted = true
            }
            // else: no tag found, imageWithoutTag stays as original image
          } else {
            // No port in registry, colon must be a tag
            const lastColonIndex = image.lastIndexOf(":")
            if (lastColonIndex > 0) {
              tag = image.substring(lastColonIndex + 1)
              imageWithoutTag = image.substring(0, lastColonIndex)
              tagWasExtracted = true
            }
          }
        } else {
          // Single part (no registry): colon is always a tag
          const lastColonIndex = image.lastIndexOf(":")
          if (lastColonIndex > 0) {
            tag = image.substring(lastColonIndex + 1)
            imageWithoutTag = image.substring(0, lastColonIndex)
            tagWasExtracted = true
          }
        }
        
        // For single-part images (e.g., "busybox"), convert to full Docker Hub format
        // Railway's API requires fully qualified names for library images
        if (parts.length === 1) {
          return `docker.io/library/${imageWithoutTag}:${tag}`
        }
        
        // Recalculate parts from imageWithoutTag to check registry properly
        const partsWithoutTag = imageWithoutTag.split("/")
        
        // For two-part images without registry (e.g., "org/image"), assume Docker Hub
        // Check for registry indicators: dots (domain) or colons (port)
        const firstPart = partsWithoutTag[0]
        const hasRegistryIndicator = firstPart.includes(".") || firstPart.includes(":")
        if (partsWithoutTag.length === 2 && !hasRegistryIndicator) {
          return `docker.io/${imageWithoutTag}:${tag}`
        }
        
        // For images that already have a registry, ensure tag is present
        if (!tagWasExtracted) {
          // No tag was present, add the default tag
          const lastPart = partsWithoutTag[partsWithoutTag.length - 1]
          partsWithoutTag[partsWithoutTag.length - 1] = `${lastPart}:${tag}`
          return partsWithoutTag.join("/")
        }
        
        // Already has tag and registry, return normalized form
        return `${imageWithoutTag}:${tag}`
      }

      // Normalize image reference before sending to Railway
      const normalizedImage = normalizeImageForRailway(input.image)

      // Create Railway service
      const railwayServiceId = await ctx.railway.createService(
        serviceName,
        projectId,
        normalizedImage,
        railwayEnvId,
      )

      return {
        id: railwayServiceId,
        railwayServiceId,
        name: serviceName,
        image: normalizedImage, // Return normalized image (what was actually sent to Railway)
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

        return { success: true }
      } catch (error) {
        operationLocks.release(railwayServiceId, "start")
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
        // Try to get deployment ID from service list first (avoids unnecessary getServiceDetails call)
        let deploymentId: string | null = null
        
        // Get Railway services (raw data from Railway API)
        const services = await ctx.railway.listServices()
        
        const service = services.find(svc => svc.id === railwayServiceId)
        if (service) {
          // Extract deployment ID from service data
          const latestDeployment = service.deployments.edges[0]?.node
          const activeStatuses = ["SUCCESS", "BUILDING", "DEPLOYING"]
          
          if (latestDeployment && 
              latestDeployment.environmentId === railwayEnvId &&
              activeStatuses.includes(latestDeployment.status)) {
            // Use deployment ID from list if service is active
            deploymentId = latestDeployment.id
          }
        }

        // Fall back to getServiceDetails if deployment ID not available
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

      return { success: true }
    }),
})

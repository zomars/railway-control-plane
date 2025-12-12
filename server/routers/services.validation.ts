import { z } from "zod"

/**
 * Validates that an image reference has a basic valid format
 * Checks for common patterns like registry/image:tag, image:tag, etc.
 */
function isValidImageFormat(image: string): boolean {
  if (!image || image.trim().length === 0) {
    return false
  }

  const trimmed = image.trim()
  
  // Basic format checks:
  // - Should not start or end with /, :, or .
  // - Should contain at least one valid character
  // - Should not have consecutive slashes
  // - Should not have consecutive colons (except for port numbers)
  
  if (trimmed.startsWith("/") || trimmed.endsWith("/")) {
    return false
  }
  
  if (trimmed.startsWith(":") || trimmed.endsWith(":")) {
    return false
  }
  
  if (trimmed.includes("//")) {
    return false
  }
  
  // Check for valid characters (alphanumeric, dots, colons, slashes, hyphens, underscores)
  if (!/^[a-zA-Z0-9._:\/-]+$/.test(trimmed)) {
    return false
  }
  
  return true
}

/**
 * Validate Docker image by checking if it exists in Docker Hub
 * Supports: docker.io/library/image:tag, docker.io/org/image:tag, image:tag, org/image:tag
 * For non-Docker Hub registries, validates format only (Railway will validate when pulling)
 * 
 * IMPORTANT: This function ALWAYS throws errors for invalid images - never returns false silently
 * 
 * @param image - Docker image reference to validate
 * @throws Error if image is invalid, doesn't exist, or validation fails
 */
export async function validateDockerImage(image: string): Promise<void> {
  if (!image || image.trim().length === 0) {
    throw new Error("Docker image is required")
  }
  
  const trimmed = image.trim()
  
  // Parse image reference: [registry/]namespace/image[:tag]
  const parts = trimmed.split("/")
  const lastPart = parts[parts.length - 1]
  
  if (!lastPart || lastPart.trim().length === 0) {
    throw new Error("Invalid Docker image format: image name cannot be empty")
  }
  
  // Extract tag (everything after the last colon)
  const colonIndex = lastPart.lastIndexOf(":")
  const imageName = colonIndex > 0 ? lastPart.substring(0, colonIndex) : lastPart
  const tag = colonIndex > 0 ? lastPart.substring(colonIndex + 1) : "latest"
  
  if (!imageName || imageName.trim().length === 0) {
    throw new Error("Invalid Docker image format: image name cannot be empty")
  }
  
  // Determine if this is a Docker Hub image and extract namespace/repository
  let namespace: string
  let repository: string
  let isDockerHub = false
  
  if (parts.length === 1) {
    // Format: "image" or "image:tag" - Docker Hub library image
    isDockerHub = true
    namespace = "library"
    repository = imageName
  } else if (parts.length === 2) {
    // Format: "org/image" or "org/image:tag"
    // Check if first part is a registry (has dot or colon for port) vs Docker Hub namespace
    const firstPart = parts[0]
    const hasRegistryIndicator = firstPart.includes(".") || firstPart.includes(":")
    
    if (firstPart === "docker.io" || !hasRegistryIndicator) {
      // Docker Hub format (explicit or implicit)
      isDockerHub = true
      namespace = firstPart === "docker.io" ? "library" : firstPart
      repository = imageName
    } else {
      // Other registry (e.g., ghcr.io, quay.io, localhost:5000)
      // Validate format only - can't validate existence without credentials
      if (!isValidImageFormat(trimmed)) {
        throw new Error(
          `Invalid Docker image format: "${trimmed}". ` +
          `Please use a valid image reference format (e.g., "ghcr.io/org/app:tag" or "nginx:latest")`
        )
      }
      // Format is valid, but we can't verify existence - Railway will validate when pulling
      return
    }
  } else if (parts.length >= 3) {
    // Format: "registry.io/org/image" or "docker.io/org/image"
    if (parts[0] === "docker.io" || parts[0] === "registry-1.docker.io") {
      isDockerHub = true
      namespace = parts[1]
      repository = imageName
    } else {
      // Other registry - validate format only
      if (!isValidImageFormat(trimmed)) {
        throw new Error(
          `Invalid Docker image format: "${trimmed}". ` +
          `Please use a valid image reference format (e.g., "ghcr.io/org/app:tag" or "nginx:latest")`
        )
      }
      // Format is valid, but we can't verify existence - Railway will validate when pulling
      return
    }
  } else {
    throw new Error(`Invalid Docker image format: "${trimmed}". Image reference is malformed`)
  }
  
  // For Docker Hub images, check if they exist via Registry API v2
  if (isDockerHub) {
    // Set up timeout (15 seconds)
    const timeoutMs = 15000
    const abortController = new AbortController()
    const timeoutId = setTimeout(() => {
      abortController.abort()
    }, timeoutMs)
    
    try {
      // Docker Hub requires authentication even for public images
      // First, get a token from the auth service
      const scope = `repository:${namespace}/${repository}:pull`
      const authUrl = `https://auth.docker.io/token?service=registry.docker.io&scope=${encodeURIComponent(scope)}`
      
      // Add Docker Hub authentication if credentials are provided
      const dockerHubUsername = process.env.DOCKER_HUB_USERNAME
      const dockerHubToken = process.env.DOCKER_HUB_TOKEN
      
      const authHeaders: HeadersInit = {
        "User-Agent": "Railway-Control-Plane/1.0",
      }
      
      if (dockerHubUsername && dockerHubToken) {
        // Use Basic Auth with username and Personal Access Token
        const auth = Buffer.from(`${dockerHubUsername}:${dockerHubToken}`).toString("base64")
        authHeaders["Authorization"] = `Basic ${auth}`
      }
      
      // Get authentication token with timeout
      const authResponse = await fetch(authUrl, {
        method: "GET",
        headers: authHeaders,
        signal: abortController.signal,
      })
      
      clearTimeout(timeoutId)
      
      if (!authResponse.ok) {
        const errorText = await authResponse.text().catch(() => "Unknown error")
        throw new Error(
          `Failed to authenticate with Docker Hub (status ${authResponse.status}): ${errorText}. ` +
          `Image: ${trimmed}`
        )
      }
      
      const authData = await authResponse.json() as { token?: string }
      const token = authData.token
      
      if (!token) {
        throw new Error(
          `Docker Hub auth service did not return a token. ` +
          `Image: ${trimmed}, Response: ${JSON.stringify(authData)}`
        )
      }
      
      // Use Docker Registry API v2 to check if image manifest exists
      // Format: https://registry-1.docker.io/v2/{namespace}/{repository}/manifests/{tag}
      const apiUrl = `https://registry-1.docker.io/v2/${namespace}/${repository}/manifests/${tag}`
      
      // Prepare headers with Bearer token
      const headers: HeadersInit = {
        "User-Agent": "Railway-Control-Plane/1.0",
        "Accept": "application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json",
        "Authorization": `Bearer ${token}`,
      }
      
      // Set up timeout for manifest check
      const manifestAbortController = new AbortController()
      const manifestTimeoutId = setTimeout(() => {
        manifestAbortController.abort()
      }, timeoutMs)
      
      // Use GET instead of HEAD to read error response body for 401/403 cases
      const response = await fetch(apiUrl, {
        method: "GET",
        headers,
        signal: manifestAbortController.signal,
      })
      
      clearTimeout(manifestTimeoutId)
      
      // Read response body for error analysis
      const responseBody = await response.text().catch(() => "Unable to read response body")
      
      // 200 = exists, 401/403 = exists but requires auth (still valid), 404 = doesn't exist
      if (response.status === 404) {
        throw new Error(
          `Docker image not found: "${trimmed}". ` +
          `The image "${namespace}/${repository}:${tag}" does not exist in Docker Hub. ` +
          `Please verify the image name and tag are correct.`
        )
      }
      
      // For 401/403, check if it's a non-existent repository vs existing private repository
      // Docker Hub returns 401 for non-existent repositories, especially for library images
      if (response.status === 401 || response.status === 403) {
        // For library images (public Docker Hub images), 401/403 typically means the image doesn't exist
        // Library images are public and should return 200 if they exist
        if (namespace === "library") {
          throw new Error(
            `Docker image not found: "${trimmed}". ` +
            `The image "${namespace}/${repository}:${tag}" does not exist in Docker Hub. ` +
            `Please verify the image name and tag are correct.`
          )
        }
        
        // For non-library images, check response body for indicators of non-existent repository
        const bodyLower = responseBody.toLowerCase()
        
        // If response indicates repository doesn't exist, treat as 404
        if (bodyLower.includes("repository name not known") || 
            bodyLower.includes("repository not found") ||
            bodyLower.includes("name unknown") ||
            bodyLower.includes("manifest unknown")) {
          throw new Error(
            `Docker image not found: "${trimmed}". ` +
            `The image "${namespace}/${repository}:${tag}" does not exist in Docker Hub. ` +
            `Please verify the image name and tag are correct.`
          )
        }
        // Otherwise, treat as existing private repository (requires auth)
        return // Image exists but requires auth
      }
      
      // 200 = exists and accessible
      if (response.status === 200) {
        return // Image exists, validation successful
      }
      
      // Unexpected status code
      throw new Error(
        `Unexpected response from Docker Registry API (status ${response.status}): ${responseBody.substring(0, 200)}. ` +
        `Image: ${trimmed}, Manifest URL: ${apiUrl}`
      )
    } catch (error) {
      // Handle timeout/abort errors
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(
          `Validation timeout: Docker Hub API did not respond within ${timeoutMs / 1000} seconds. ` +
          `Image: "${trimmed}". Please try again or verify your network connection.`
        )
      }
      
      // Re-throw with context if it's already our error
      if (error instanceof Error && (error.message.includes("Docker") || error.message.includes("image") || error.message.includes("not found"))) {
        throw error
      }
      
      // Wrap other errors (network, etc.) with context
      const errorMessage = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Failed to validate Docker image "${trimmed}": ${errorMessage}. ` +
        `This may be a network error or Docker Hub API issue. Please try again.`
      )
    }
  }
}

/**
 * Zod schema for creating a service with Docker image validation
 * Uses async superRefine to validate that the Docker image exists
 */
export const createServiceSchema = z.object({
  image: z
    .string()
    .min(1, "Docker image is required")
    .superRefine(async (val, ctx) => {
      // Validate Docker image
      try {
        await validateDockerImage(val)
        // If validation succeeds, no issue is added
      } catch (error) {
        // Convert validation error to Zod issue
        const errorMessage = error instanceof Error ? error.message : String(error)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: errorMessage,
        })
      }
    }),
})

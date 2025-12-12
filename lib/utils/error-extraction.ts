/**
 * Extracts a human-readable error message from potentially JSON-formatted error strings.
 * Handles tRPC validation errors that may be serialized as JSON.
 */
export function extractErrorMessage(value: unknown): string | null {
  if (!value) return null

  // Handle string values (may be JSON-formatted)
  if (typeof value === "string") {
    const trimmed = value.trim()
    
    // Try to parse as JSON if it looks like JSON
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed)
        
        // Handle array of error objects (common in Zod validation errors)
        if (Array.isArray(parsed) && parsed.length > 0) {
          const firstError = parsed[0]
          if (typeof firstError === "object" && firstError !== null && "message" in firstError) {
            return String(firstError.message)
          }
        }
        
        // Handle single error object
        if (typeof parsed === "object" && parsed !== null && "message" in parsed) {
          return String(parsed.message)
        }
      } catch {
        // Not valid JSON, fall through to return original string
      }
    }
    
    return value
  }

  // Handle object values
  if (typeof value === "object" && value !== null && "message" in value) {
    return String(value.message)
  }

  return String(value)
}

/**
 * Checks if an error message is related to Docker image validation.
 */
export function isImageValidationError(message: string): boolean {
  const imageErrorKeywords = [
    "Docker image",
    "Invalid Docker image",
    "not found",
    "cannot start with",
    "Invalid Docker image format",
  ]
  
  return imageErrorKeywords.some((keyword) => message.includes(keyword))
}

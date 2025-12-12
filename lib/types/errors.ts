/**
 * Minimal type helpers for error handling
 * Uses unknown and type narrowing instead of explicit types
 */

/**
 * Type guard to check if value has a response property
 */
export function hasResponse(value: unknown): value is { response?: unknown } {
  return typeof value === "object" && value !== null && "response" in value
}

/**
 * Type guard to check if value has errors array
 */
function hasErrors(value: unknown): value is { errors?: unknown[] } {
  return typeof value === "object" && value !== null && "errors" in value
}

/**
 * Type guard to check if value has a message property
 */
export function hasMessage(value: unknown): value is { message?: unknown } {
  return typeof value === "object" && value !== null && "message" in value
}

/**
 * Type guard to check if value has a status property
 */
export function hasStatus(value: unknown): value is { status?: unknown } {
  return typeof value === "object" && value !== null && "status" in value
}

/**
 * Type guard to check if value has headers property
 */
export function hasHeaders(value: unknown): value is { headers?: unknown } {
  return typeof value === "object" && value !== null && "headers" in value
}

/**
 * Type guard to check if value has data property
 */
export function hasData(value: unknown): value is { data?: unknown } {
  return typeof value === "object" && value !== null && "data" in value
}

/**
 * Type guard to check if value has cause property
 */
export function hasCause(value: unknown): value is { cause?: unknown } {
  return typeof value === "object" && value !== null && "cause" in value
}

/**
 * Type guard to check if value has request property
 */
export function hasRequest(value: unknown): value is { request?: { query?: unknown; document?: unknown; variables?: unknown } } {
  return typeof value === "object" && value !== null && "request" in value
}

/**
 * Safely extract errors array from GraphQL error response
 */
export function getGraphQLErrors(error: unknown): unknown[] {
  if (!hasResponse(error) || !hasErrors(error.response)) {
    return []
  }
  return Array.isArray(error.response.errors) ? error.response.errors : []
}

/**
 * Safely extract message from error
 */
export function getErrorMessage(error: unknown): string {
  if (hasMessage(error) && typeof error.message === "string") {
    return error.message
  }
  return "Unknown error"
}

/**
 * Safely extract status code from error
 */
export function getErrorStatus(error: unknown): number | undefined {
  if (hasResponse(error) && hasStatus(error.response)) {
    const status = error.response.status
    if (typeof status === "number") {
      return status
    }
  }
  if (hasStatus(error)) {
    const status = error.status
    if (typeof status === "number") {
      return status
    }
  }
  return undefined
}

/**
 * Type guard to check if value is a plain object record
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Headers)
}

/**
 * Safely extract headers from error
 */
export function getErrorHeaders(error: unknown): Headers | Record<string, unknown> | null {
  if (hasResponse(error) && hasHeaders(error.response)) {
    const headers = error.response.headers
    if (headers instanceof Headers) {
      return headers
    }
    if (isRecord(headers)) {
      return headers
    }
  }
  if (hasHeaders(error)) {
    const headers = error.headers
    if (headers instanceof Headers) {
      return headers
    }
    if (isRecord(headers)) {
      return headers
    }
  }
  return null
}

/**
 * Simple in-memory cache with stale-while-revalidate pattern
 */
class RailwayCache {
  private cache = new Map<string, { data: any; timestamp: number }>()
  private readonly defaultTTL = 30000 // 30 seconds (optimized for Hobby plan limits)

  /**
   * Get cached data, or fetch if not cached or stale
   * Returns stale data immediately while fetching fresh data in background
   */
  async get<T>(
    key: string,
    fetcher: () => Promise<T>,
    ttl: number = this.defaultTTL,
  ): Promise<T> {
    const cached = this.cache.get(key)
    const now = Date.now()

    // If we have fresh data, return it
    if (cached && now - cached.timestamp < ttl) {
      return cached.data as T
    }

    // If we have stale data, return it immediately and refresh in background
    if (cached) {
      // Trigger background refresh (don't await)
      fetcher()
        .then((fresh) => {
          this.cache.set(key, { data: fresh, timestamp: Date.now() })
        })
        .catch((error) => {
          // Only log non-"not found" errors to reduce noise
          // Check if error indicates resource not found
          const errorStr = JSON.stringify(error).toLowerCase()
          const errorMessage = error?.message?.toLowerCase() || ""
          const isNotFound = errorMessage.includes("not found") || 
                            errorMessage.includes("does not exist") ||
                            errorStr.includes("not found") ||
                            errorStr.includes("does not exist")
          
          if (!isNotFound) {
            console.error(`[Cache] Background refresh failed for ${key}:`, error)
          }
        })
      return cached.data as T
    }

    // No cache, fetch and store
    const data = await fetcher()
    this.cache.set(key, { data, timestamp: Date.now() })
    return data
  }

  /**
   * Invalidate a cache key
   */
  invalidate(key: string): void {
    this.cache.delete(key)
  }

  /**
   * Invalidate all cache entries matching a pattern
   */
  invalidatePattern(pattern: string): void {
    for (const key of this.cache.keys()) {
      if (key.includes(pattern)) {
        this.cache.delete(key)
      }
    }
  }

  /**
   * Clear all cache
   */
  clear(): void {
    this.cache.clear()
  }
}

export const railwayCache = new RailwayCache()

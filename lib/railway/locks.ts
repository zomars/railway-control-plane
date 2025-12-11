/**
 * In-memory operation locks with TTL to prevent concurrent operations
 */
class OperationLocks {
  private locks = new Map<string, { expires: number }>()
  private readonly defaultTTL = 30000 // 30 seconds

  /**
   * Try to acquire a lock for a service operation
   * Returns true if lock was acquired, false if already locked
   */
  acquire(serviceId: string, operation: string, ttl: number = this.defaultTTL): boolean {
    const key = `${serviceId}:${operation}`
    const lock = this.locks.get(key)
    const now = Date.now()

    // If lock exists and hasn't expired, deny
    if (lock && now < lock.expires) {
      return false
    }

    // Acquire lock
    this.locks.set(key, { expires: now + ttl })
    return true
  }

  /**
   * Release a lock
   */
  release(serviceId: string, operation: string): void {
    const key = `${serviceId}:${operation}`
    this.locks.delete(key)
  }

  /**
   * Check if a service is locked
   */
  isLocked(serviceId: string, operation: string): boolean {
    const key = `${serviceId}:${operation}`
    const lock = this.locks.get(key)
    if (!lock) return false

    const now = Date.now()
    if (now >= lock.expires) {
      // Lock expired, clean it up
      this.locks.delete(key)
      return false
    }

    return true
  }

  /**
   * Clean up expired locks
   */
  cleanup(): void {
    const now = Date.now()
    for (const [key, lock] of this.locks.entries()) {
      if (now >= lock.expires) {
        this.locks.delete(key)
      }
    }
  }
}

export const operationLocks = new OperationLocks()

// Clean up expired locks every minute
if (typeof setInterval !== "undefined") {
  setInterval(() => {
    operationLocks.cleanup()
  }, 60000)
}

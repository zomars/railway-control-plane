export interface RateLimitResult {
  isLimited: boolean
  retryAfter: number | null
}

export interface RateLimiter {
  check(ip: string): RateLimitResult
  recordFailure(ip: string): void
  clear(ip: string): void
}

interface AttemptRecord {
  attempts: number[]
  lockedUntil: number | null
}

class InMemoryRateLimiter implements RateLimiter {
  private store = new Map<string, AttemptRecord>()
  private readonly maxAttempts = 5
  private readonly timeWindow = 15 * 60 * 1000 // 15 minutes
  private readonly lockoutDuration = 15 * 60 * 1000 // 15 minutes

  constructor() {
    if (typeof setInterval !== "undefined") {
      setInterval(() => this.cleanup(), 60 * 1000)
    }
  }

  check(ip: string): RateLimitResult {
    const now = Date.now()
    const record = this.store.get(ip)

    if (!record) {
      return { isLimited: false, retryAfter: null }
    }

    if (record.lockedUntil && now < record.lockedUntil) {
      return {
        isLimited: true,
        retryAfter: Math.ceil((record.lockedUntil - now) / 1000),
      }
    }

    if (record.lockedUntil && now >= record.lockedUntil) {
      record.lockedUntil = null
    }

    const recent = this.getRecentAttempts(record.attempts, now)
    record.attempts = recent

    if (recent.length >= this.maxAttempts) {
      if (!record.lockedUntil) {
        record.lockedUntil = now + this.lockoutDuration
      }
      return {
        isLimited: true,
        retryAfter: Math.ceil((record.lockedUntil - now) / 1000),
      }
    }

    return { isLimited: false, retryAfter: null }
  }

  recordFailure(ip: string): void {
    const now = Date.now()
    const record = this.store.get(ip) || { attempts: [], lockedUntil: null }

    record.attempts.push(now)
    record.attempts = this.getRecentAttempts(record.attempts, now)

    if (record.attempts.length >= this.maxAttempts && !record.lockedUntil) {
      record.lockedUntil = now + this.lockoutDuration
    }

    this.store.set(ip, record)
  }

  clear(ip: string): void {
    this.store.delete(ip)
  }

  private getRecentAttempts(attempts: number[], now: number): number[] {
    return attempts.filter((ts) => now - ts < this.timeWindow)
  }

  private cleanup(): void {
    const now = Date.now()
    for (const [ip, record] of this.store.entries()) {
      const recent = this.getRecentAttempts(record.attempts, now)
      const isLocked = record.lockedUntil && now < record.lockedUntil

      if (recent.length === 0 && !isLocked) {
        this.store.delete(ip)
      } else {
        record.attempts = recent
      }
    }
  }
}

export const createRateLimiter = (): RateLimiter => new InMemoryRateLimiter()

export const getClientIP = (request: Request): string => {
  const forwardedFor = request.headers.get("x-forwarded-for")
  if (forwardedFor) return forwardedFor.split(",")[0]?.trim() || "unknown"

  const realIP = request.headers.get("x-real-ip")
  if (realIP) return realIP.trim()

  const cfIP = request.headers.get("cf-connecting-ip")
  if (cfIP) return cfIP.trim()

  return "unknown"
}

import { type NextRequest, NextResponse } from "next/server"
import { RailwayServiceManager } from "@/lib/railway/service-manager"
import { railwayCache } from "@/lib/railway/cache"
import { operationLocks } from "@/lib/railway/locks"
import crypto from "crypto"

interface RailwayWebhookPayload {
  type: string
  projectId: string
  serviceId: string
  deploymentId: string
  status: string
}

function verifySignature(payload: string, signature: string | null): boolean {
  if (!signature) return false

  const secret = process.env.RAILWAY_WEBHOOK_SECRET
  if (!secret) {
    console.warn("[v0] RAILWAY_WEBHOOK_SECRET not set, skipping verification")
    return true // Allow in dev mode
  }

  const hmac = crypto.createHmac("sha256", secret)
  hmac.update(payload)
  const digest = hmac.digest("hex")

  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(digest))
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text()
    const signature = req.headers.get("x-railway-signature")

    // Verify webhook signature
    if (!verifySignature(rawBody, signature)) {
      console.error("[v0] Invalid webhook signature")
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 })
    }

    const payload: RailwayWebhookPayload = JSON.parse(rawBody)
    console.log("[v0] Received webhook:", payload.type, payload.serviceId, payload.status)

    // Verify service exists in Railway (no database lookup needed)
    const railway = new RailwayServiceManager()
    const serviceStatus = await railway.getServiceStatus(payload.serviceId)

    if (!serviceStatus) {
      console.warn("[v0] Service not found in Railway:", payload.serviceId)
      return NextResponse.json({ message: "Service not found" }, { status: 200 })
    }

    // Release lock if this is a terminal state
    const isTerminalState =
      payload.status === "SUCCESS" ||
      payload.status === "FAILED" ||
      payload.status === "CRASHED" ||
      payload.status === "REMOVED" ||
      payload.status === "COMPLETED"

    if (isTerminalState) {
      operationLocks.release(payload.serviceId, "start")
      operationLocks.release(payload.serviceId, "stop")
      operationLocks.release(payload.serviceId, "remove")
    }

    // Invalidate cache for this service
    railwayCache.invalidatePattern(`service:${payload.serviceId}`)
    railwayCache.invalidatePattern("services:")

    // Optional: Auto-stop for jobs (if we want to keep this feature)
    // We could check for a Railway variable like _CONTROL_PLANE_TYPE=JOB
    // For now, we'll skip this since we removed ServiceType

    console.log("[v0] Webhook processed for service:", payload.serviceId, "status:", payload.status)

    return NextResponse.json({ message: "Webhook processed" })
  } catch (error) {
    console.error("[v0] Webhook processing error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

import { type NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/db"
import { ServiceStatus } from "@prisma/client"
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
    console.log("[v0] Received webhook:", payload.type, payload.serviceId)

    // Find service in database
    const service = await prisma.serviceRegistry.findUnique({
      where: { railwayServiceId: payload.serviceId },
    })

    if (!service) {
      console.warn("[v0] Service not found:", payload.serviceId)
      return NextResponse.json({ message: "Service not tracked" }, { status: 200 })
    }

    // Map Railway deployment status to our FSM states
    let newStatus: ServiceStatus | null = null

    switch (payload.status) {
      case "SUCCESS":
        newStatus = ServiceStatus.ACTIVE
        break
      case "FAILED":
      case "CRASHED":
        newStatus = ServiceStatus.ERROR
        break
      case "REMOVED":
        newStatus = ServiceStatus.STOPPED
        break
      case "BUILDING":
      case "DEPLOYING":
        newStatus = ServiceStatus.BOOTING
        break
    }

    if (newStatus) {
      const isTerminalState =
        newStatus === ServiceStatus.ACTIVE ||
        newStatus === ServiceStatus.ERROR ||
        newStatus === ServiceStatus.STOPPED

      await prisma.serviceRegistry.update({
        where: { id: service.id },
        data: {
          status: newStatus,
          ...(isTerminalState ? { isLocked: false } : {}), // Release lock only on terminal state
          lastDeploymentId: payload.deploymentId, // Keep track of latest deployment
        },
      })

      console.log("[v0] Updated service status:", service.name, "->", newStatus)
    }

    return NextResponse.json({ message: "Webhook processed" })
  } catch (error) {
    console.error("[v0] Webhook processing error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

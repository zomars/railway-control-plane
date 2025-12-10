import { type NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/db"
import { ServiceState } from "@prisma/client"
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
    let newState: ServiceState | null = null

    switch (payload.status) {
      case "SUCCESS":
        newState = ServiceState.ACTIVE
        break
      case "FAILED":
      case "CRASHED":
        newState = ServiceState.ERROR
        break
      case "REMOVED":
        newState = ServiceState.STOPPED
        break
    }

    if (newState) {
      await prisma.serviceRegistry.update({
        where: { id: service.id },
        data: {
          state: newState,
          isLocked: false, // Release lock on terminal state
        },
      })

      console.log("[v0] Updated service state:", service.name, "->", newState)
    }

    return NextResponse.json({ message: "Webhook processed" })
  } catch (error) {
    console.error("[v0] Webhook processing error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

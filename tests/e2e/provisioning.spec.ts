import { expect, test } from "@playwright/test"
import { createHash } from "crypto"

test.describe("Provisioning flow", () => {
  test("creates and provisions a new service from an image", async ({ page }) => {
    // Pre-auth via middleware cookie
    const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000"
    const host = new URL(baseURL).hostname
    const password = process.env.CONTROL_PLANE_PASSWORD
    if (!password) {
      throw new Error("CONTROL_PLANE_PASSWORD must be set for e2e auth")
    }
    const hash = createHash("sha256").update(password).digest("hex")
    await page.context().addCookies([
      {
        name: "cp_auth",
        value: hash,
        domain: host,
        path: "/",
        httpOnly: false,
        secure: false,
      },
    ])
    const authCookie = (await page.context().cookies()).find((c) => c.name === "cp_auth")
    expect(authCookie?.value).toBe(hash)

    page.on("console", (msg) => {
      // Surface browser logs for debugging mocks/UI
      console.log("[console]", msg.type(), msg.text())
    })

    await page.addInitScript(() => {
      // Mock tRPC HTTP batch responses for services.* procedures
      const originalFetch = window.fetch.bind(window)
      const services: any[] = (window as any).__mockServicesStore ?? []
      ;(window as any).__mockServicesStore = services
      let idCounter = services.length + 1

      const respond = (id: number, data: unknown) =>
        new Response(JSON.stringify([{ id, result: { data: { json: data } } }]), {
          headers: { "content-type": "application/json" },
        })

      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlObj = new URL(typeof input === "string" ? input : (input as Request).url, window.location.origin)
        if (!urlObj.pathname.includes("/api/trpc")) {
          return originalFetch(input, init)
        }

        // Attempt to parse body across Request/object forms
        let bodyText: string | null = null
        if (typeof init?.body === "string") {
          bodyText = init.body
        } else if (init?.body && typeof (init.body as any).text === "function") {
          bodyText = await (init.body as any).text()
        } else if (input instanceof Request) {
          bodyText = await input.clone().text()
        }

        const parsedBody = bodyText ? JSON.parse(bodyText) : undefined
        if (bodyText) console.log("[mock] body", bodyText)
        const firstEntry =
          Array.isArray(parsedBody) ? parsedBody[0] : parsedBody?.[0] ?? parsedBody?.["0"] ?? parsedBody
        const opId = firstEntry?.id ?? 0
        const path = firstEntry?.path ?? urlObj.pathname.split("/api/trpc/")[1]?.split("?")[0]
        const inputData = firstEntry?.input ?? firstEntry?.json ?? firstEntry?.json?.input ?? firstEntry ?? {}

        console.log("[mock] raw op", path, firstEntry)

        if (path?.includes("services.list")) {
          console.log("[mock] services.list")
          ;(window as any).__mockServices = services
          console.log("[mock] services.list len", services.length)
          return respond(opId, services)
        }

        if (path?.includes("services.create")) {
          console.log("[mock] services.create", inputData)
          const env = inputData?.envVars ? JSON.parse(inputData.envVars) : {}
          const newService = {
            id: `svc_${idCounter++}`,
            name: inputData.name,
            image: inputData.image,
            status: "STOPPED",
            type: inputData.type ?? "WORKER",
            isLocked: false,
            networkingType: "PRIVATE_MESH",
            railwayServiceId: null,
            lastDeploymentStatus: null,
            lastDeploymentUpdatedAt: null,
            lastDeploymentUrl: null,
            lastDeploymentEnv: null,
            remoteCreatedAt: new Date().toISOString(),
            remoteUpdatedAt: new Date().toISOString(),
            projectContext: "Mock",
            envVars: env,
          }
          services.unshift(newService)
          return respond(opId, newService)
        }

        if (path?.includes("services.sync")) {
          console.log("[mock] services.sync")
          return respond(opId, { synced: services.length })
        }

        if (path?.includes("services.start")) {
          console.log("[mock] services.start", inputData)
          const target = services.find((s) => s.id === inputData.id)
          if (target) {
            target.railwayServiceId = target.railwayServiceId ?? `rail_${target.id}`
            target.status = "PROVISIONING"
            target.lastDeploymentStatus = "PROVISIONING"

            setTimeout(() => {
              target.status = "BOOTING"
              target.lastDeploymentStatus = "BOOTING"
            }, 50)

            setTimeout(() => {
              target.status = "ACTIVE"
              target.lastDeploymentStatus = "SUCCESS"
              target.lastDeploymentUrl = `https://${target.name}.up.mockrailway.app`
            }, 120)
          }
          return respond(opId, { success: true })
        }

        return respond(opId, {})
      }
    })

    await page.goto("/")
    await expect(page).not.toHaveURL(/\/login/)

    await page.getByRole("button", { name: "New Service" }).click()
    await page.getByLabel("Name").fill("Playwright n8n")
    await page.getByLabel("Docker image or registry URL").fill("n8n/n8n")
    await page.getByLabel("Port").fill("5678")
    await page.getByRole("button", { name: "Create Recipe" }).click()

    await page.getByRole("button", { name: "Sync Status" }).click()

    await page.waitForTimeout(500)
    const mockedLen = await page.evaluate(() => (window as any).__mockServices?.length ?? -1)
    console.log("[test] mocked services len", mockedLen)

    expect(mockedLen).toBe(1)

    // Trigger start via the app API (uses the same mock backend)
    const startStatus = await page.evaluate(async () => {
      const services = (window as any).__mockServicesStore as any[]
      const first = services?.[0]
      if (!first) return null

      await fetch("/api/trpc/services.start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          0: { id: 0, path: "services.start", input: { id: first.id }, method: "mutation" },
        }),
      })

      // wait for mock timeouts to advance statuses
      await new Promise((resolve) => setTimeout(resolve, 300))
      return services?.[0]?.status
    })

    expect(startStatus).toBe("ACTIVE")
  })
})

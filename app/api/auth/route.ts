import { NextRequest, NextResponse } from "next/server"

import { sha256Hex } from "@/lib/utils"

const AUTH_COOKIE = "cp_auth"
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30 // 30 days

const missingEnvResponse = () =>
  NextResponse.json(
    { error: "CONTROL_PLANE_PASSWORD is not configured" },
    { status: 500 },
  )

export async function POST(request: NextRequest) {
  const envPassword = process.env.CONTROL_PLANE_PASSWORD
  if (!envPassword) return missingEnvResponse()

  const body = await request.json().catch(() => null)
  const providedPassword = body?.password as string | undefined

  if (!providedPassword || providedPassword !== envPassword) {
    return NextResponse.json({ error: "Invalid password" }, { status: 401 })
  }

  const hashedPassword = await sha256Hex(envPassword)
  const response = NextResponse.json({ ok: true })

  response.cookies.set({
    name: AUTH_COOKIE,
    value: hashedPassword,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: COOKIE_MAX_AGE,
  })

  return response
}

export function DELETE() {
  const response = NextResponse.json({ ok: true })

  response.cookies.set({
    name: AUTH_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  })

  return response
}

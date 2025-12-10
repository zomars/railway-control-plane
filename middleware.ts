import { NextRequest, NextResponse } from "next/server"

import { sha256Hex } from "@/lib/utils"

const AUTH_COOKIE = "cp_auth"
const LOGIN_PATH = "/login"
const AUTH_PATH = "/api/auth"
const PUBLIC_PATH_PREFIXES = [LOGIN_PATH, AUTH_PATH]

const missingEnvMessage = "CONTROL_PLANE_PASSWORD is not configured"

const isPublic = (pathname: string) =>
  PUBLIC_PATH_PREFIXES.some((path) => pathname.startsWith(path))

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl

  if (isPublic(pathname)) return NextResponse.next()

  const envPassword = process.env.CONTROL_PLANE_PASSWORD
  if (!envPassword) return new NextResponse(missingEnvMessage, { status: 500 })

  const expectedHash = await sha256Hex(envPassword)
  const sessionCookie = request.cookies.get(AUTH_COOKIE)?.value

  if (sessionCookie === expectedHash) return NextResponse.next()

  if (pathname.startsWith("/api")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const loginUrl = new URL(LOGIN_PATH, request.url)
  loginUrl.searchParams.set("from", `${pathname}${search}`)

  return NextResponse.redirect(loginUrl)
}

export const config = {
  matcher: ["/((?!.+\\.[\\w]+$|_next).*)", "/api/:path*"],
}

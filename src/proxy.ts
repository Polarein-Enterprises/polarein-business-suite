/*
 * The marketing page at the front door: with PBS_HOMEPAGE=1, someone without a session who opens / gets /product instead of
 * the sign-in page (docs/site/PLAN.md). Off by default: a firm's own server opens its sign-in page. The address stays /.
 * It only looks whether a session cookie is there; the app itself checks it, and sends an expired one to /login as before.
 */
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";

export function proxy(request: NextRequest) {
  const signedOut = !request.cookies.has(SESSION_COOKIE) && process.env.PBS_DEV_AUTOLOGIN !== "1";
  if (process.env.PBS_HOMEPAGE === "1" && signedOut) return NextResponse.rewrite(new URL("/product", request.url));
}

export const config = { matcher: "/" };

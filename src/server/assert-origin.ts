/*
 * 7.6 AC-15: the Origin check for mutating route handlers that use the session cookie (SameSite=Lax is the first line; this is the
 * second). Server Actions already get Next's own check (Origin host against x-forwarded-host or host; docs
 * app/api-reference/config/next-config-js/serverActions.md), and like it a request with NO Origin header passes: old same-origin
 * fetches and non-browser clients send none, and a browser always sends one on a cross-site POST, PUT, PATCH or DELETE.
 * Never use it on webhooks or machine-to-machine routes (Google's calendar notify, the notetaker bot, public form submit):
 * they have no browser Origin and carry their own proof. No "server-only": the node:tests load it.
 */
export function assertSameOrigin(request: Request, env: Record<string, string | undefined> = process.env): Response | null {
  const origin = request.headers.get("origin");
  if (origin === null) return null;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    host = ""; // "null" (sandboxed or cross-origin redirect) and anything unparsable
  }
  const mine = new Set<string>();
  for (const h of [request.headers.get("x-forwarded-host"), request.headers.get("host")]) if (h) mine.add(h.split(",")[0].trim().toLowerCase());
  if (env.APP_URL)
    try {
      mine.add(new URL(env.APP_URL).host.toLowerCase());
    } catch {
      // a malformed APP_URL adds nothing
    }
  if (host && mine.has(host.toLowerCase())) return null;
  return Response.json({ ok: false, error: "This request came from another site, so it was refused.", code: "FORBIDDEN" }, { status: 403 });
}

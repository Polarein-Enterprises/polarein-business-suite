/* POST /api/meetings/phone: the phone-system connector's entry (MT-22). Stub: answers 501 "not set up" and creates nothing. */
import { limited } from "@/server/meetings/ratelimit";
import { receivePhoneCall } from "@/server/meetings/phone";

export async function POST(request: Request) {
  // The stub is open (no connector token exists yet): cap it per caller and body size so it can't be used to hammer the server.
  if (await limited(`phone:${request.headers.get("x-forwarded-for") ?? "local"}`, 30)) return Response.json({ ok: false, state: "invalid", message: "Too many requests." }, { status: 429 });
  if (Number(request.headers.get("content-length") ?? 0) > 64 * 1024) return Response.json({ ok: false, state: "invalid", message: "Payload too large." }, { status: 413 });
  const r = receivePhoneCall(await request.json().catch(() => null));
  return Response.json(r, { status: r.state === "invalid" ? 400 : 501, headers: { "cache-control": "no-store" } });
}

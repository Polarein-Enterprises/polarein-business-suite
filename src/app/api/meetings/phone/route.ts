/* POST /api/meetings/phone: the phone-system connector's entry (MT-22). Stub: answers 501 "not set up" and creates nothing. */
// Unauthenticated until a connector token exists (nothing to authenticate against yet). Per-IP limit via clientIp (TRUST_PROXY), one shared bucket without it.
import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { clientIp } from "@/lib/forms";
import { limited } from "@/server/meetings/ratelimit";
import { receivePhoneCall } from "@/server/meetings/phone";

const MAX_BODY = 64 * 1024;

export async function POST(request: Request) {
  // The stub is open (no connector token exists yet): cap it per caller and body size so it can't be used to hammer the server.
  if (await limited(`phone:${clientIp(request.headers) ?? "shared"}`, 30)) return Response.json({ ok: false, state: "invalid", message: "Too many requests." }, { status: 429 });
  const tooLarge = () => Response.json({ ok: false, state: "invalid", message: "Payload too large." }, { status: 413 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return tooLarge();
  let payload: unknown = null;
  try {
    payload = JSON.parse(new TextDecoder().decode(await cappedBytes(request, MAX_BODY)));
  } catch (e) {
    if (isTooLarge(e)) return tooLarge();
  }
  const r = receivePhoneCall(payload);
  return Response.json(r, { status: r.state === "invalid" ? 400 : 501, headers: { "cache-control": "no-store" } });
}

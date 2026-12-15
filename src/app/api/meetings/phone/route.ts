/* POST /api/meetings/phone: the phone-system connector's entry (MT-22). Stub: answers 501 "not set up" and creates nothing. */
import { receivePhoneCall } from "@/server/meetings/phone";

export async function POST(request: Request) {
  const r = receivePhoneCall(await request.json().catch(() => null));
  return Response.json(r, { status: r.state === "invalid" ? 400 : 501, headers: { "cache-control": "no-store" } });
}

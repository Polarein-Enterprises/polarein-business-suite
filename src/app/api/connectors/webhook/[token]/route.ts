/* POST /api/connectors/webhook/[token] (7.9 AU-9): an incoming webhook. Everything is in receiveWebhook. */
import { receiveWebhook } from "@/server/connectors/webhooks-in";

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  // gate: public (the address is a 256-bit token stored hashed, and the body must carry its HMAC signature)
  return receiveWebhook((await params).token, request);
}

/* /api/connectors/whatsapp/[token] (7.9 AU-11): Meta's check of the address (GET) and the message webhook (POST). */
import { receiveWhatsapp, verifyWhatsapp } from "@/server/connectors/whatsapp";

type Context = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Context) {
  // gate: public (the address is a 256-bit token stored hashed, and the verify token must match)
  return verifyWhatsapp((await params).token, request);
}

export async function POST(request: Request, { params }: Context) {
  // gate: public (the address is a 256-bit token stored hashed, and the body must carry Meta's signature)
  return receiveWhatsapp((await params).token, request);
}

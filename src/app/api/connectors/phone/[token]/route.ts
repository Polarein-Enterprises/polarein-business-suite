/* GET or POST /api/connectors/phone/[token] (7.9 AU-10): the Exotel or Knowlarity call-end webhook. Everything is in receiveCall. */
import { receiveCall } from "@/server/connectors/phone";
import * as uploads from "@/server/meetings/service";

type Context = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Context) {
  // gate: public (the address is a 256-bit token stored hashed; these providers sign nothing)
  return receiveCall((await params).token, request, uploads);
}

export async function POST(request: Request, { params }: Context) {
  // gate: public (the address is a 256-bit token stored hashed; these providers sign nothing)
  return receiveCall((await params).token, request, uploads);
}

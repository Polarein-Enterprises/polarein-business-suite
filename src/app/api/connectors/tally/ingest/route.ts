/* GET and POST /api/connectors/tally/ingest (7.9 AU-7): the Tally agent. Everything is in receiveTally. */
import { receiveTally } from "@/server/connectors/tally";

export async function GET(request: Request) {
  // gate: public (a 256-bit connection token in the Authorization header, stored hashed, that reaches only this route)
  return receiveTally(request);
}

export async function POST(request: Request) {
  // gate: public (a 256-bit connection token in the Authorization header, stored hashed, that reaches only this route)
  return receiveTally(request);
}

import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { clientIp } from "@/lib/forms";
import { CORS, exchangeToken, NO_STORE } from "@/server/mcp/oauth";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });

export async function POST(req: Request) {
  const invalid = () => Response.json({ error: "invalid_request" }, { status: 400, headers });
  if (!(req.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) return invalid();
  let text: string;
  try { text = new TextDecoder().decode(await cappedBytes(req, 8192)); } catch (e) { if (isTooLarge(e)) return invalid(); throw e; }
  const r = await exchangeToken(new URLSearchParams(text), clientIp(req.headers));
  return Response.json(r.body, { status: r.status, headers });
}

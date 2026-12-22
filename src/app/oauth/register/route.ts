import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { clientIp } from "@/lib/forms";
import { CORS, NO_STORE } from "@/server/mcp/oauth";
import { registerClient } from "@/server/mcp/register";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });

export async function POST(req: Request) {
  let text: string;
  try {
    text = new TextDecoder().decode(await cappedBytes(req, 8192));
  } catch (e) {
    if (isTooLarge(e)) return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers });
    throw e;
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers }); }
  const r = await registerClient(body, clientIp(req.headers));
  return Response.json(r.body, { status: r.status, headers });
}

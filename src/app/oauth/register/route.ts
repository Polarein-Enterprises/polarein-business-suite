import { clientIp } from "@/lib/forms";
import { CORS, NO_STORE } from "@/server/mcp/oauth";
import { registerClient } from "@/server/mcp/register";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });

export async function POST(req: Request) {
  const text = await req.text();
  if (text.length > 8192) return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers }); }
  const r = await registerClient(body, clientIp(req.headers));
  return Response.json(r.body, { status: r.status, headers });
}

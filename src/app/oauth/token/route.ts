import { clientIp } from "@/lib/forms";
import { CORS, exchangeToken, NO_STORE } from "@/server/mcp/oauth";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });

export async function POST(req: Request) {
  const text = await req.text();
  if (text.length > 8192 || !(req.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded"))
    return Response.json({ error: "invalid_request" }, { status: 400, headers });
  const r = await exchangeToken(new URLSearchParams(text), clientIp(req.headers));
  return Response.json(r.body, { status: r.status, headers });
}

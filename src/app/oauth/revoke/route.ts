import { CORS, NO_STORE, revokeToken } from "@/server/mcp/oauth";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });

export async function POST(req: Request) {
  const text = await req.text();
  if (text.length <= 8192) {
    const f = new URLSearchParams(text);
    const t = f.get("token"), c = f.get("client_id");
    await revokeToken(t, c);
  }
  return new Response(null, { status: 200, headers });
}

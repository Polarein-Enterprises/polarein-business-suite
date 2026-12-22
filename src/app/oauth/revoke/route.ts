import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { CORS, NO_STORE, revokeToken } from "@/server/mcp/oauth";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });

export async function POST(req: Request) {
  let text: string | null = null;
  try { text = new TextDecoder().decode(await cappedBytes(req, 8192)); } catch (e) { if (!isTooLarge(e)) throw e; }
  if (text !== null) {
    const f = new URLSearchParams(text);
    const t = f.get("token"), c = f.get("client_id");
    await revokeToken(t, c);
  }
  return new Response(null, { status: 200, headers });
}

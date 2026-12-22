import { authServerMetadata, CORS, NO_STORE, oauthOrigin } from "@/server/mcp/oauth";

const headers = { ...NO_STORE, ...CORS };
export const OPTIONS = () => new Response(null, { status: 204, headers });
export function GET(req: Request) {
  const origin = oauthOrigin(req.headers.get("host"));
  if (!origin) return Response.json({ error: "APP_URL is not set" }, { status: 404, headers });
  return Response.json(authServerMetadata(origin), { headers });
}

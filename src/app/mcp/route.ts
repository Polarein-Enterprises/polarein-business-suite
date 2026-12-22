/*
 * 7.7 SN-12: POST /mcp, MCP Streamable HTTP in stateless mode (one server and transport per request, plain JSON answers).
 * gate: the REST gate authenticateApiRequest( is not used here; /mcp has its own bearer gate, authenticateMcpRequest (OAuth access tokens).
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { authenticateMcpRequest } from "@/server/mcp/auth";
import { oauthOrigin } from "@/server/mcp/oauth";
import { buildMcpServer } from "@/server/mcp/tools";

export const dynamic = "force-dynamic";
const MAX_BODY = 1_000_000;
const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status, headers: { ...NO_STORE, ...headers } });

export async function POST(req: Request) {
  // A browser page on another site must not be able to drive a signed-in connector: a missing Origin (server to server) or ours only.
  const origin = req.headers.get("origin");
  if (origin && origin !== oauthOrigin(req.headers.get("host"))) return fail(403, "Origin not allowed.");

  const version = req.headers.get("mcp-protocol-version");
  if (version && !SUPPORTED_PROTOCOL_VERSIONS.includes(version)) return fail(400, `Unsupported protocol version: ${version.slice(0, 40)}`);

  const auth = await authenticateMcpRequest(req);
  if (!auth.ok) return fail(auth.status, auth.message, auth.headers);

  // The body is read here with a hard cap (the Content-Length header alone can lie).
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return fail(413, "Request too large.");
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const r = await reader?.read();
    if (!r || r.done) break;
    size += r.value.length;
    if (size > MAX_BODY) return fail(413, "Request too large.");
    chunks.push(r.value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return fail(400, "Invalid JSON.");
  }

  const server = buildMcpServer({ actor: auth.actor, grant: auth.grant, write: auth.write, ip: auth.ip });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req, { parsedBody: parsed });
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, headers });
}

const notPost = () => fail(405, "Use POST.", { Allow: "POST" });
export const GET = notPost;
export const DELETE = notPost;

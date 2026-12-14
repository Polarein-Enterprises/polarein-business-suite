/*
 * GET /api/unfurl?url=<link>: { url, title, description, icon } for a bookmark card (WS-14).
 * The fetch and its SSRF guard live in src/server/unfurl.ts. Errors are { error } with a plain message.
 * ponytail: no rate limit or cache; each card asks once and keeps the result in its block props.
 */
import { getCurrentUser } from "@/server/session";
import { unfurl } from "@/server/unfurl";

export async function GET(request: Request) {
  await getCurrentUser(); // signed-in people only (dev user until 7.6)
  const url = new URL(request.url).searchParams.get("url") ?? "";
  if (!url || url.length > 2048) return Response.json({ error: "Give a link to preview." }, { status: 400 });
  try {
    return Response.json(await unfurl(url), { headers: { "cache-control": "private, max-age=3600" } });
  } catch (e) {
    const msg = e instanceof Error && !/^(ECONN|ENOTFOUND|EAI_)/.test((e as NodeJS.ErrnoException).code ?? "") ? e.message : "";
    return Response.json({ error: msg && msg.length < 120 && !/abort/i.test(msg) ? `Couldn't preview this link: ${msg}` : "Couldn't preview this link." }, { status: 422 });
  }
}

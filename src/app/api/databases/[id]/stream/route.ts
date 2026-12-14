/*
 * GET /api/databases/<id>/stream: 7.2.15 (TB-15) server-sent events, one `{tableId, version}` ping each time the
 * table's data changes anywhere, so every open screen re-runs its view. Needs view access; never sends row data.
 */
import { z } from "zod";
import { AppError, requirePage } from "@/server/pages";
import { getCurrentUser } from "@/server/session";
import { onTableChange } from "@/server/table-stream";

export async function GET(request: Request, ctx: RouteContext<"/api/databases/[id]/stream">) {
  const { id } = await ctx.params;
  try {
    if (!z.uuid().safeParse(id).success) throw new AppError("NOT_FOUND", "Not found");
    const table = await requirePage(await getCurrentUser(), id, "view");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Not found");
  } catch (e) {
    if (e instanceof AppError) return new Response(null, { status: e.code === "NOT_FOUND" ? 404 : 403 });
    throw e;
  }

  const enc = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      const send = (s: string) => {
        try {
          c.enqueue(enc.encode(s));
        } catch {
          stop();
        }
      };
      const off = await onTableChange(id, () => send(`data: ${JSON.stringify({ tableId: id, version: Date.now() })}\n\n`));
      const beat = setInterval(() => send(": beat\n\n"), 25_000); // keeps proxies from closing an idle stream
      // Access is checked when a stream opens, so each one ends after 5 minutes: the browser reconnects (and the
      // view reloads once) through the check above, and someone who lost access stops getting pings.
      // ponytail: up to 5 minutes of id-only pings after losing access; re-check per beat if that matters.
      const end = setTimeout(() => {
        stop();
        try {
          c.close();
        } catch {}
      }, 5 * 60_000);
      stop = () => {
        off();
        clearInterval(beat);
        clearTimeout(end);
      };
      if (request.signal.aborted) return stop();
      request.signal.addEventListener("abort", () => stop());
      send("retry: 3000\n\n");
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" } });
}

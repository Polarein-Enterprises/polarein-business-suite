/*
 * GET /api/notifications/stream: 7.7 SN-5 server-sent events, one `{unread}` count when the stream opens and each time my
 * Inbox changes anywhere. Counts only, never content. Last-Event-ID is the last count the browser saw: an unchanged count on
 * reconnect is not sent again. Ends after 5 minutes so the browser reconnects through the session check below.
 */
import { withWorkspace } from "@/server/db/tenant";
import { frame, onUnreadChange, unreadCount } from "@/server/notify/stream";
import { getSignedInUser } from "@/server/session";

const HEADERS = { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" };

export async function GET(request: Request) {
  const user = await getSignedInUser();
  if (!user) return new Response(null, { status: 401, headers: { "cache-control": "no-store" } });
  const seen = Number(request.headers.get("last-event-id"));
  let last = Number.isInteger(seen) && request.headers.get("last-event-id") ? seen : -1;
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
      let timer: ReturnType<typeof setTimeout> | undefined;
      const push = async () => {
        // 7.8 GP-1: a push is called from the process's one LISTEN connection, so it names its own organisation.
        const n = await withWorkspace(user.workspaceId, () => unreadCount(user)).catch(() => null);
        if (n !== null && n !== last) send(frame((last = n)));
      };
      const off = await onUnreadChange(user.id, () => {
        clearTimeout(timer); // a burst of changes (Mark all as read) becomes one count
        timer = setTimeout(push, 150);
      });
      const beat = setInterval(() => send(": beat\n\n"), 25_000);
      const end = setTimeout(() => {
        stop();
        try {
          c.close();
        } catch {}
      }, 5 * 60_000);
      stop = () => {
        off();
        clearTimeout(timer);
        clearInterval(beat);
        clearTimeout(end);
      };
      if (request.signal.aborted) return stop();
      request.signal.addEventListener("abort", () => stop());
      send("retry: 3000\n\n");
      await push();
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: HEADERS });
}

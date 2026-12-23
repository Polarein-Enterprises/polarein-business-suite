/* 7.9: where a workflow notice leads, and which addresses are this app's own. Pure: used by both processes and the Inbox. */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const WORKFLOW_LINK = new RegExp(`^/(approvals|settings/organisation/workflows)/${UUID}$`, "i");

/** The screen a notice of this event opens, or null. Only ever a path of this app, made from an id. */
export function noticeLink(event: unknown, params: Record<string, unknown> | null | undefined): string | null {
  const path =
    event === "workflow.approval" ? `/approvals/${String(params?.step_id)}` : event === "workflow.broken" ? `/settings/organisation/workflows/${String(params?.workflow_id)}` : null;
  return path && WORKFLOW_LINK.test(path) ? path : null;
}

/**
 * Is this address one of this app's own incoming webhooks? Sending to it would have the app feed itself. Another name for the
 * same server can't be seen here; the limit of run starts a minute catches what gets round this.
 */
export function isOwnIncoming(url: string, appUrl = process.env.APP_URL ?? "http://localhost:3100"): boolean {
  try {
    const to = new URL(url);
    const own = new URL(appUrl);
    const host = (u: URL) => u.hostname.toLowerCase().replace(/\.$/, "");
    const path = decodeURIComponent(to.pathname).replace(/\/{2,}/g, "/").toLowerCase();
    return host(to) === host(own) && path.startsWith("/api/connectors/webhook/");
  } catch {
    return false;
  }
}

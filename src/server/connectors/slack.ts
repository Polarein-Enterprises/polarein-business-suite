/* 7.9 AU-6 Slack. Outbound only through pinnedRequest (`deps` is for tests). Loaded by the collab process: no "server-only" import. */
import type { PinnedDeps } from "../net/pinned-request";

export type SlackTargetUser = { userId: string } | { channelId: string };
export type SlackResult = { ok: true } | { ok: false; reason: "not_connected" | "no_slack_user" | "failed" };

/**
 * Posts to a channel, or as a direct message to a PBS user matched to Slack by email. `message.url` is the link back. Never
 * throws for a Slack refusal; marks the connection ok or failed (revoked token: needs_attention) and logs the call.
 */
export async function postSlack(workspaceId: string, target: SlackTargetUser, message: { text: string; url: string }, deps?: PinnedDeps): Promise<SlackResult> {
  void [workspaceId, target, message, deps];
  throw new Error("not built");
}

/** The channels a rule may post to. Empty when not connected. */
export async function listSlackChannels(workspaceId: string, deps?: PinnedDeps): Promise<{ id: string; name: string }[]> {
  void [workspaceId, deps];
  throw new Error("not built");
}

/** auth.revoke, for disconnect(). */
export async function revokeSlack(connectionId: string, deps?: PinnedDeps): Promise<void> {
  void [connectionId, deps];
  throw new Error("not built");
}

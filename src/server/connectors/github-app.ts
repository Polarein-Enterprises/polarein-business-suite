/*
 * 7.9 AU-8 the GitHub App itself (phase 5). Kept apart from github.ts, which writes rows: disconnect() reaches this file from the
 * alert path (registry, connections), and rules only notify (automations-notify-only.test.ts). No "server-only" import.
 */
import type { PinnedDeps } from "../net/pinned-request";

/** Removes the app's installation, for disconnect(). */
export async function revokeGithub(connectionId: string, deps?: PinnedDeps): Promise<void> {
  void [connectionId, deps];
  throw new Error("not built");
}

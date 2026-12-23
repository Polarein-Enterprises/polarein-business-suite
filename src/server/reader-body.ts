/*
 * A page's stored body keeps the titles its mentions, links to pages and link chips were made with. Before a body leaves
 * the server as text (export, print, present, version and template previews, meeting notes files, MCP), the ones whose
 * page, row or meeting this reader can't open are blanked, the same way as in a client's copy (src/lib/client-doc.ts).
 */
import { deriveClientState, needsOf } from "@/lib/client-doc";
import { openPageIds } from "./pages";
import type { CurrentUser } from "./session";

export async function bodyFor(user: CurrentUser, state: Uint8Array | null | undefined) {
  const ids = [...needsOf(state).pageRefs];
  if (!ids.length) return state ?? null;
  return deriveClientState(state, { viewerId: user.id, clientIds: new Set(), openPages: await openPageIds(user, ids) });
}

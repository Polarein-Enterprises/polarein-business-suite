/*
 * 7.8 GP-12: what a signed-out person may see (sign-in, invitation and setup pages): the organisation's name, logo,
 * login message and default language. Only when this server holds exactly one organisation: with several, naming any
 * would tell a stranger which organisations are here. No ids, no people. Not a "use server" file: server pages call it.
 * The logo is inlined as a data: URL because /api/files needs a signed-in person. Anyone can open /login, so the answer is
 * kept for 60 seconds; the settings saves drop it (ttlCache is per process).
 */
import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { readGeneralSettings } from "@/lib/general-settings";
import { orgMark } from "@/lib/org";
import { ttlCache } from "@/lib/ttl-cache";
import { fileIdOf, ICON_IMAGE_TYPES, isFileUrl } from "@/lib/teamspace-icon";
import { db, schema } from "@/server/db";
import { asSystem } from "@/server/db/tenant";
import { openFile } from "@/server/files";

const LOGO_MAX = 2 * 1024 * 1024;

export type PublicBranding = { name: string; logo: string | null; loginMessage: string; language: string };

async function logoData(q: Pick<typeof db, "select">, workspaceId: string, url: string | undefined) {
  if (!url || !isFileUrl(url)) return null;
  const [f] = await q.select().from(schema.files).where(and(eq(schema.files.id, fileIdOf(url)), eq(schema.files.workspaceId, workspaceId)));
  if (!f || !ICON_IMAGE_TYPES.includes(f.mime) || f.size > LOGO_MAX) return null;
  const stored = await openFile(f.storageKey);
  if (!stored) return null;
  return `data:${f.mime};base64,${Buffer.from(await new Response(stored.stream()).arrayBuffer()).toString("base64")}`;
}

const cache = ttlCache<PublicBranding | null>(60_000);
export const dropPublicBranding = () => cache.drop("");

/** `q` is for tests: a transaction that leaves one organisation, rolled back. It is never cached. */
export async function getPublicBranding(q: Pick<typeof db, "select"> = db): Promise<PublicBranding | null> {
  return q === db ? cache.get("", () => asSystem(() => load(db))) : load(q); // "does this server hold one organisation?"
}

async function load(q: Pick<typeof db, "select">): Promise<PublicBranding | null> {
  const w = schema.workspaces;
  const rows = await q.select({ id: w.id, name: w.name, settings: w.settings }).from(w).where(isNull(w.deletedAt)).limit(2);
  if (rows.length !== 1) return null;
  const [ws] = rows;
  const s = readGeneralSettings(ws.settings);
  return { name: ws.name, logo: await logoData(q, ws.id, orgMark(ws.settings).logoUrl), loginMessage: s["login.message"], language: s["workspace.language"] };
}

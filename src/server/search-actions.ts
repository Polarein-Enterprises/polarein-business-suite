"use server";
/* 7.7 SN-1, SN-3: server actions for the /search page and the palette's body matches. Every export signs the person in; access rules live in src/server/search/. */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { isClient } from "@/lib/access";
import { RECENT_KEY, readRecent } from "@/lib/sidebar-prefs";
import { db, schema } from "./db";
import { AppError, myTeamspaceIds } from "./pages";
import { getSearchAdminStatus, rebuildSearchIndex, type SearchAdminStatus } from "./search/admin";
import { quickSearch } from "./search/quick-search";
import { searchWorkspace, type SearchItem, type SearchResult } from "./search/workspace-search";
import { getCurrentUser } from "./session";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
async function run<T>(fn: () => Promise<T>): Promise<R<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    console.error("[search]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Search didn't answer. Try again." };
  }
}

const Opts = z.object({
  types: z.array(z.enum(["page", "row", "file", "meeting"])).max(4).optional(),
  teamspaceIds: z.array(z.string().max(40)).max(100).optional(),
  editedBy: z.string().max(40).optional(),
  editedFrom: z.string().max(40).optional(),
  editedTo: z.string().max(40).optional(),
  sort: z.enum(["relevance", "edited"]).optional(),
  cursor: z.string().max(40).nullish(),
});
const date = (s?: string) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s) : undefined);

export async function searchAll(q: unknown, o: unknown): Promise<R<SearchResult>> {
  const user = await getCurrentUser();
  return run(async () => {
    const v = Opts.parse(o ?? {});
    return searchWorkspace(user, z.string().max(200).catch("").parse(q), { ...v, editedFrom: date(v.editedFrom), editedTo: date(v.editedTo), cursor: v.cursor ?? null });
  });
}

/** Body and row matches for ⌘K, with the sidebar's Recent list as the boost. */
export async function searchQuick(q: unknown): Promise<{ items: SearchItem[]; slow: boolean }> {
  const user = await getCurrentUser();
  const recentIds = readRecent(user.settings?.[RECENT_KEY]);
  return quickSearch(user, z.string().max(200).catch("").parse(q), { recentIds }).catch(() => ({ items: [], slow: false }));
}

export type SearchFilterOptions = { teamspaces: { id: string; name: string }[]; people: { id: string; name: string }[]; admin: boolean };
export async function searchFilterOptions(): Promise<R<SearchFilterOptions>> {
  const user = await getCurrentUser();
  return run(async () => {
    const ids = await myTeamspaceIds(user);
    const teamspaces = ids.length ? await db.select({ id: schema.teamspaces.id, name: schema.teamspaces.name }).from(schema.teamspaces).where(and(inArray(schema.teamspaces.id, ids), eq(schema.teamspaces.workspaceId, user.workspaceId), isNull(schema.teamspaces.archivedAt))) : [];
    // A client never gets the list of people.
    const people = isClient(user) ? [] : await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(and(eq(schema.users.workspaceId, user.workspaceId), eq(schema.users.active, true), isNull(schema.users.removedAt)));
    return { teamspaces: teamspaces.sort((a, b) => a.name.localeCompare(b.name)), people: people.sort((a, b) => a.name.localeCompare(b.name)), admin: user.role === "owner" || user.role === "admin" };
  });
}

export async function searchAdminStatus(): Promise<R<SearchAdminStatus>> {
  const user = await getCurrentUser();
  return run(() => getSearchAdminStatus(user));
}

/** Starts a rebuild without waiting for it: the panel polls searchAdminStatus. */
export async function startSearchRebuild(): Promise<R<true>> {
  const user = await getCurrentUser();
  return run(async () => {
    await getSearchAdminStatus(user); // refuses non-admins before anything starts
    void rebuildSearchIndex(user).catch((e) => console.error("[search rebuild]", e instanceof Error ? e.message : e));
    return true as const;
  });
}

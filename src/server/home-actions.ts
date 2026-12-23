"use server";
/*
 * The Workspace home layout (src/lib/home-layout.ts): the person's own in users.settings, the workspace default in
 * workspaces.settings, both under "home.layout". One jsonb statement each, so the other keys stay as they are.
 */
import { eq, sql } from "drizzle-orm";
import { LAYOUT_KEY, readLayout } from "@/lib/home-layout";
import { db, schema } from "./db";
import { blankOutsiders } from "./outsiders";
import { AppError } from "./pages";
import { requireAdmin } from "./org-run";
import { getCurrentUser } from "./session";

type Saved = { ok: true } | { ok: false; error: string };

/** The layout to store (lenient read: unknown widgets dropped, bad settings defaulted), or "clear" for null. */
function parse(input: unknown): { ok: true; json: string | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, json: null };
  const layout = readLayout(input);
  if (!layout) return { ok: false, error: "That isn't a home layout." };
  return { ok: true, json: JSON.stringify(layout) };
}

const put = (column: typeof schema.users.settings | typeof schema.workspaces.settings, json: string | null) =>
  json === null ? sql`${column} - ${LAYOUT_KEY}::text` : sql`${column} || jsonb_build_object(${LAYOUT_KEY}::text, ${json}::jsonb)`;

/** My own home layout; null goes back to the workspace default. */
export async function saveHomeLayout(input: unknown): Promise<Saved> {
  const p = parse(input);
  if (!p.ok) return p;
  const user = await getCurrentUser();
  const json = await blankOutsiders(user.workspaceId, p.json);
  await db.update(schema.users).set({ settings: put(schema.users.settings, json) }).where(eq(schema.users.id, user.id));
  return { ok: true };
}

/**
 * The workspace default, for everyone without their own layout; null goes back to the built-in one.
 * Owners and admins only.
 */
export async function saveWorkspaceHomeLayout(input: unknown): Promise<Saved> {
  const p = parse(input);
  if (!p.ok) return p;
  let user;
  try {
    user = await requireAdmin();
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
  const json = await blankOutsiders(user.workspaceId, p.json);
  await db.transaction(async (tx) => {
    await tx.update(schema.workspaces).set({ settings: put(schema.workspaces.settings, json) }).where(eq(schema.workspaces.id, user.workspaceId));
    await tx.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "workspace.home_layout", detail: { cleared: p.json === null } });
  });
  return { ok: true };
}

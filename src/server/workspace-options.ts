/*
 * Workspace option library (docs/migrations/7.2-workspace-options.sql): an option created in any Select, Multi-select or
 * Status column is kept for the workspace, with who made it and when. A new option whose name the workspace already has
 * (case-insensitive, per kind) reuses that entry's colour, group and creator instead of making a duplicate.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { PropOption, PropType } from "@/lib/props/types";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const { workspaceOptions, users } = schema;
type Exec = Pick<typeof db, "select" | "insert">;

export const optionKind = (type: PropType | string) => (type === "status" ? "status" : type === "select" || type === "multi_select" ? "select" : null);

/**
 * The column's next option list with creators stamped by the server (never taken from the client): options already on
 * the column keep theirs; a new one is looked up in the library (reuse) or added to it as made by `userId` now.
 */
export async function stampOptions(tx: Exec, workspaceId: string, userId: string, type: PropType, current: PropOption[], next: PropOption[]): Promise<PropOption[]> {
  const kind = optionKind(type);
  if (!kind) return next;
  const was = new Map(current.map((o) => [o.id, o]));
  const out: PropOption[] = [];
  for (const o of next) {
    const old = was.get(o.id);
    if (old) {
      out.push({ ...o, createdBy: old.createdBy ?? null, ...(old.createdAt ? { createdAt: old.createdAt } : {}) });
      continue;
    }
    const grp = kind === "status" ? (o.group ?? "todo") : null;
    await tx.insert(workspaceOptions).values({ workspaceId, kind, name: o.name, color: o.color, grp, createdBy: userId }).onConflictDoNothing();
    const [lib] = await tx
      .select()
      .from(workspaceOptions)
      .where(and(eq(workspaceOptions.workspaceId, workspaceId), eq(workspaceOptions.kind, kind), sql`lower(${workspaceOptions.name}) = lower(${o.name})`));
    out.push({ ...o, name: lib.name, color: lib.color as PropOption["color"], ...(lib.grp ? { group: lib.grp } : {}), createdBy: lib.createdBy, createdAt: lib.createdAt.toISOString() });
  }
  return out;
}

export type LibraryOption = { id: string; kind: "select" | "status"; name: string; color: PropOption["color"]; group: PropOption["group"] | null; createdBy: string | null; createdAt: string };

/** The signed-in person's workspace library plus names for every creator. Guests get nothing. */
export async function readLibrary(user: CurrentUser, ex: Pick<typeof db, "select"> = db): Promise<{ options: LibraryOption[]; names: Record<string, string> }> {
  if (user.role === "guest") return { options: [], names: {} };
  const rows = await ex.select().from(workspaceOptions).where(eq(workspaceOptions.workspaceId, user.workspaceId)).orderBy(asc(sql`lower(${workspaceOptions.name})`));
  const people = await ex.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, user.workspaceId));
  return {
    options: rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, color: r.color as PropOption["color"], group: r.grp, createdBy: r.createdBy, createdAt: r.createdAt.toISOString() })),
    names: Object.fromEntries(people.map((p) => [p.id, p.name])),
  };
}

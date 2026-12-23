"use server";

/* 7.9 AU-8 Settings ▸ Connectors ▸ GitHub: owners and admins only. The tables a merge may change, and to which status. */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { translator } from "@/i18n/translator";
import { canManageOrg } from "@/lib/org";
import { activeConnection, auditConnection } from "./connectors/connections";
import type { GithubConfig, GithubTable } from "./connectors/github";
import { requireColumns } from "./connectors/setup";
import { db, schema } from "./db";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

const say = translator(undefined, "connectors");
const { connections: c } = schema;

async function requireGithubAdmin() {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", say("error.adminsOnly"));
  return me;
}

export async function githubSettings(): Promise<{ id: string; account: string; status: string; lastError: string | null; tables: GithubTable[] } | null> {
  const me = await requireGithubAdmin();
  const row = await activeConnection(me.workspaceId, "github");
  return row ? { id: row.id, account: row.name, status: row.status, lastError: row.lastError, tables: (row.config as GithubConfig).tables ?? [] } : null;
}

const input = z.strictObject({
  connectionId: z.uuid(),
  tables: z.array(z.strictObject({ tableId: z.uuid(), statusPropId: z.uuid(), mergedValue: z.string().min(1).max(100) })).max(20),
});

/** Merges are written as whoever saved this, checked again each time. */
export async function saveGithubTables(value: z.input<typeof input>): Promise<void> {
  const me = await requireGithubAdmin();
  const parsed = input.safeParse(value);
  if (!parsed.success || new Set(parsed.data.tables.map((t) => t.tableId)).size !== parsed.data.tables.length) throw new AppError("VALIDATION", say("error.invalid"));
  const { connectionId, tables } = parsed.data;
  const row = await activeConnection(me.workspaceId, "github");
  if (!row || row.id !== connectionId) throw new AppError("NOT_FOUND", say("error.notFound"));
  for (const t of tables) {
    const props = await requireColumns(me, t.tableId, [[t.statusPropId, ["status", "select"]]]);
    if (!props.get(t.statusPropId)!.options.some((o) => o.id === t.mergedValue)) throw new AppError("VALIDATION", say("error.badColumn"));
  }
  await db.transaction(async (tx) => {
    await tx.update(c).set({ config: { tables }, reach: { tables: tables.map((t) => t.tableId) }, createdBy: me.id, status: "active", lastError: null, updatedAt: new Date() }).where(eq(c.id, row.id));
    await auditConnection(tx, row, "connector.tables_changed", me.id);
  });
}

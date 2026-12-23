"use server";

/*
 * 4B Button execution (server-side steps: add_row, edit_rows). Client-only UI steps (confirm,
 * insert_blocks, open_url) are validated via zod in src/lib/buttons.ts and run on the client in order.
 */
import { ownSentence } from "@/lib/refusal";
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { buttonActionsListSchema, editRowsTargets, monthCandidates } from "@/lib/buttons";
import { resolveToken } from "@/lib/components";
import { cleanValue, type Prop, type Row } from "@/lib/db-props";
import { ACTOR_TYPES } from "@/lib/props/more";
import { db, schema } from "./db";
import { hiddenPropIds, stripHidden, withoutHidden } from "./hidden-props";
import { bindActor } from "./more-types";
import { viewableRowIds } from "./relations";
import { getProps } from "./databases";
import { withoutOutsiders } from "./outsiders";
import { AppError, lastSiblingPosition, requirePage } from "./pages";
import { touch } from "./page-data";
import { setRowLinks } from "./relations";
import { getCurrentUser, type CurrentUser } from "./session";
import { lockRows, rowWritten, sameTypes } from "./table-engine";
import { homeUnder } from "./page-tree";

const { pages } = schema;
const uuid = z.uuid();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    const data = await fn();
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the button actions and try again." };
    throw e;
  }
}

function resolveButtonValue(prop: Prop, raw: unknown, userId: string, today: string): unknown {
  if (raw === "@month" || raw === "@this_month") {
    const m = monthCandidates(today);
    if (prop.type === "date") return m.firstOfMonth;
    if (prop.type === "select" || prop.type === "status") {
      const opt = prop.options.find((o) => {
        const n = o.name.toLowerCase();
        return n === m.shortLabel.toLowerCase() || n === m.longLabel.toLowerCase() || n === m.ym;
      });
      return opt ? opt.id : null;
    }
    if (prop.type === "text") return m.longLabel;
    return m.firstOfMonth;
  }
  return resolveToken(raw, userId, today);
}

/** The table's columns this person sees (PRD 7.6 AC-25): a button reads, tests and writes no others. */
const columnsFor = async (user: CurrentUser, tableId: string) => withoutHidden(await getProps(tableId), await hiddenPropIds(user, tableId)) as Prop[];

/** The rows among these that this person can open. */
const openRows = async <R extends { id: string }>(user: CurrentUser, tableId: string, rows: R[]) => {
  const ok = await viewableRowIds(user, rows.map((r) => ({ id: r.id, parentId: tableId, accessRestricted: false })));
  return rows.filter((r) => ok.has(r.id));
};

type Audit = { prop: Prop; action: string; detail: Record<string, unknown> };
const auditCells = async (tx: Pick<typeof db, "insert">, user: CurrentUser, pageId: string, audits: Audit[]) => {
  if (audits.length) await tx.insert(schema.auditLog).values(audits.map((a) => ({ workspaceId: user.workspaceId, actorId: user.id, pageId, action: a.action, detail: { propId: a.prop.id, prop: a.prop.name, ...a.detail } })));
};

/** What one value of the action stores, or null to clear it. A vote, signature or approval is the presser's own, as from the cell. */
async function cellValue(user: CurrentUser, prop: Prop, raw: unknown, today: string, before: unknown) {
  const resolved = resolveButtonValue(prop, raw, user.id, today);
  const bound = ACTOR_TYPES.has(prop.type) ? bindActor(user, prop as Parameters<typeof bindActor>[1], before, resolved) : { value: resolved };
  try {
    return { value: await withoutOutsiders(user.workspaceId, prop.type, cleanValue(prop, bound.value)), audit: bound.audit };
  } catch (e) {
    throw new AppError("VALIDATION", `${prop.name}: ${ownSentence(e)}`);
  }
}

/** Runs the server-side write actions (`add_row`, `edit_rows`) of a button block or button column. */
export async function runButtonActions(input: {
  actions: unknown[];
  rowId?: string;
  databaseId?: string;
  today: string;
}) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({
        actions: buttonActionsListSchema,
        rowId: uuid.optional(),
        databaseId: uuid.optional(),
        today: isoDay,
      })
      .parse(input);

    const addedRowIds: string[] = [];
    const updatedRowIds: string[] = [];

    for (const action of v.actions) {
      if (action.type === "add_row") {
        const table = await requirePage(user, action.databaseId, "edit");
        if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Target table no longer exists.");
        const props = await columnsFor(user, table.id);
        const cells: Record<string, unknown> = {};
        const relations: { prop: Prop; targetIds: string[] }[] = [];
        const audits: Audit[] = [];

        for (const [propId, raw] of Object.entries(action.values)) {
          const prop = props.find((p) => p.id === propId);
          if (!prop || prop.type === "title") continue;
          if (prop.type === "relation") {
            const relDbId = prop.config?.relation?.databaseId;
            if ((raw === "@month" || raw === "@this_month") && relDbId) {
              const m = monthCandidates(v.today);
              const targets = await db
                .select({ id: pages.id, title: pages.title })
                .from(pages)
                .where(and(eq(pages.parentId, relDbId), isNull(pages.deletedAt)));
              const hit = (await openRows(user, relDbId, targets)).find((t) => {
                const lower = t.title.toLowerCase();
                return lower === m.longLabel.toLowerCase() || lower === m.shortLabel.toLowerCase() || lower === m.ym;
              });
              if (hit) relations.push({ prop: prop as Prop, targetIds: [hit.id] });
            } else if (Array.isArray(raw)) {
              const targetIds = raw.filter((x): x is string => typeof x === "string" && uuid.safeParse(x).success);
              if (targetIds.length) relations.push({ prop: prop as Prop, targetIds });
            }
            continue;
          }
          const made = await cellValue(user, prop, raw, v.today, undefined);
          if (made.value !== null) cells[prop.id] = made.value;
          if (made.audit) audits.push({ prop, ...made.audit });
        }

        const position = generateKeyBetween(await lastSiblingPosition(table, table.id), null);
        const rowId = await db.transaction(async (tx) => {
          await lockRows(tx, user.workspaceId);
          await sameTypes(tx, (props as Prop[]).filter((p) => p.id in cells));
          const [row] = await tx
            .insert(pages)
            .values({
              workspaceId: table.workspaceId,
              ...(await homeUnder(tx, table.id, table)),
              parentId: table.id,
              title: action.title ?? "",
              props: cells,
              position,
              createdBy: user.id,
              ...touch(user),
            })
            .returning({ id: pages.id });
          for (const rel of relations) {
            await setRowLinks(tx, user, { id: row.id, parentId: table.id }, rel.prop as never, rel.targetIds);
          }
          await auditCells(tx, user, row.id, audits);
          await rowWritten(tx, row.id);
          return row.id;
        });
        addedRowIds.push(rowId);
      } else if (action.type === "edit_rows") {
        // H5: the clicked row, explicit ids, or an explicit filter capped at EDIT_ROWS_CAP; never "every row".
        const target = await editRowsTargets(action, {
          rowId: v.rowId,
          databaseId: v.databaseId,
          meId: user.id,
          today: v.today,
          loadRows: async (databaseId) => {
            const table = await requirePage(user, databaseId, "edit");
            if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Target table no longer exists.");
            const live = await db.select().from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt)));
            const rows = live.map((r) => ({
              id: r.id,
              title: r.title,
              props: r.props ?? {},
              computed: (r.computed ?? {}) as Record<string, unknown>,
              meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.lastEditedAt?.toISOString() ?? null, editedBy: r.lastEditedBy ?? null, number: r.rowNumber ?? null },
            }));
            const hidden = await hiddenPropIds(user, table.id);
            return { props: withoutHidden(await getProps(table.id), hidden) as Prop[], rows: stripHidden(await openRows(user, table.id, rows), hidden) as Row[] };
          },
        });
        if (!target.ok) throw new AppError("VALIDATION", target.error);

        const checked = new Map<string, Awaited<ReturnType<typeof requirePage>>>();
        for (const rowId of target.rowIds) {
          const row = await requirePage(user, rowId, "edit");
          if (row.deletedAt) continue;
          // M7: setCell's checks: the row's parent is a table (the one asked for, if any). The database lock is schema-only
          // (requireUnlockedSchema: rows still change when locked), so setCell, and these cell writes, don't refuse on it.
          if (!row.parentId || (target.databaseId && row.parentId !== target.databaseId)) throw new AppError("VALIDATION", "That row isn't in this table.");
          let table = checked.get(row.parentId);
          if (!table) {
            table = await requirePage(user, row.parentId, "view");
            if (table.kind !== "database") throw new AppError("VALIDATION", "That row isn't in a table.");
            checked.set(row.parentId, table);
          }
          const props = await columnsFor(user, row.parentId);
          // Only the cells the action names are written, so what somebody else is typing in the row stays.
          const set: Record<string, unknown> = {};
          const unset: string[] = [];
          const written: Prop[] = [];
          const audits: Audit[] = [];
          for (const [propId, raw] of Object.entries(action.values)) {
            const prop = props.find((p) => p.id === propId);
            if (!prop || prop.type === "title" || prop.type === "relation") continue;
            const made = await cellValue(user, prop, raw, v.today, (row.props as Record<string, unknown> | null)?.[prop.id]);
            if (made.value === null) unset.push(prop.id);
            else set[prop.id] = made.value;
            written.push(prop);
            if (made.audit) audits.push({ prop, ...made.audit });
          }
          await db.transaction(async (tx) => {
            await lockRows(tx, user.workspaceId);
            await sameTypes(tx, written);
            await tx
              .update(pages)
              .set({
                ...(action.title !== undefined ? { title: action.title } : {}),
                props: sql`(coalesce(${pages.props}, '{}'::jsonb) - array(select jsonb_array_elements_text(${JSON.stringify(unset)}::jsonb))) || ${JSON.stringify(set)}::jsonb`,
                ...touch(user),
              })
              .where(eq(pages.id, row.id));
            await auditCells(tx, user, row.id, audits);
            await rowWritten(tx, row.id);
          });
          updatedRowIds.push(row.id);
        }
      }
    }

    return { addedRowIds, updatedRowIds };
  });
}

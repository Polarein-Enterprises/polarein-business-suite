"use server";

/*
 * 4B Button execution (server-side steps: add_row, edit_rows). Client-only UI steps (confirm,
 * insert_blocks, open_url) are validated via zod in src/lib/buttons.ts and run on the client in order.
 */
import { ownSentence } from "@/lib/refusal";
import { and, eq, isNull } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { buttonActionsListSchema, editRowsTargets, monthCandidates } from "@/lib/buttons";
import { resolveToken } from "@/lib/components";
import { cleanValue, type Prop, type Row } from "@/lib/db-props";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { withoutOutsiders } from "./outsiders";
import { AppError, lastSiblingPosition, requirePage } from "./pages";
import { touch } from "./page-data";
import { setRowLinks } from "./relations";
import { getCurrentUser } from "./session";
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
        const props = await getProps(table.id);
        const cells: Record<string, unknown> = {};
        const relations: { prop: Prop; targetIds: string[] }[] = [];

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
              const hit = targets.find((t) => {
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
          const resolved = resolveButtonValue(prop as Prop, raw, user.id, v.today);
          try {
            const clean = await withoutOutsiders(user.workspaceId, prop.type, cleanValue(prop as Prop, resolved));
            if (clean !== null) cells[prop.id] = clean;
          } catch (e) {
            throw new AppError("VALIDATION", `${prop.name}: ${ownSentence(e)}`);
          }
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
            return { props: (await getProps(table.id)) as Prop[], rows: rows as Row[] };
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
          const props = await getProps(row.parentId);
          const nextProps = { ...(row.props ?? {}) };
          for (const [propId, raw] of Object.entries(action.values)) {
            const prop = props.find((p) => p.id === propId);
            if (!prop || prop.type === "title" || prop.type === "relation") continue;
            const resolved = resolveButtonValue(prop as Prop, raw, user.id, v.today);
            try {
              const clean = await withoutOutsiders(user.workspaceId, prop.type, cleanValue(prop as Prop, resolved));
              if (clean === null) delete nextProps[prop.id];
              else nextProps[prop.id] = clean;
            } catch (e) {
              throw new AppError("VALIDATION", `${prop.name}: ${ownSentence(e)}`);
            }
          }
          await db.transaction(async (tx) => {
            await lockRows(tx, user.workspaceId);
            await sameTypes(tx, (props as Prop[]).filter((p) => p.id in action.values && p.type !== "title" && p.type !== "relation"));
            await tx
              .update(pages)
              .set({
                ...(action.title !== undefined ? { title: action.title } : {}),
                props: nextProps,
                ...touch(user),
              })
              .where(eq(pages.id, row.id));
            await rowWritten(tx, row.id);
          });
          updatedRowIds.push(row.id);
        }
      }
    }

    return { addedRowIds, updatedRowIds };
  });
}

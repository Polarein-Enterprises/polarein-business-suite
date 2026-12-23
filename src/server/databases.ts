import "server-only";
import { workspaceTemplates } from "./template-cache";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Prop, Row } from "@/lib/props/types";
import { hasStates } from "@/lib/props/more";
import { defaultOptions } from "@/lib/props/registry";
import { threadsOf } from "@/lib/threads";
import { db, schema } from "./db";
import { deriveTitle, isDerived, primaryOf } from "@/lib/title";
import { attachLinks, withReadValues } from "./relations";
import { hiddenPropIds, stripHidden, stripValues, withoutHidden } from "./hidden-props";
import type { CurrentUser } from "./session";

const { pages, databaseProps, dbTemplates, users } = schema;

export type Person = { id: string; name: string };

/** Active people in the workspace, for person cells. */
export function workspacePeople(user: CurrentUser): Promise<Person[]> {
  return db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true))).orderBy(asc(users.name));
}

/** A database's columns in order. Callers check access to the database page first. */
export async function getProps(databasePageId: string): Promise<Prop[]> {
  const rows = await db
    .select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options, config: databaseProps.config, description: databaseProps.description })
    .from(databaseProps)
    .where(eq(databaseProps.databasePageId, databasePageId))
    .orderBy(sql`${databaseProps.position} collate "C"`);
  // Approval, verification and SLA columns made before their states were stored as options have none: filters, groups and labels read them.
  return rows.map((p) => (!p.options?.length && hasStates(p.type) ? { ...p, options: defaultOptions(p.type as Prop["type"]) } : p)) as Prop[];
}

/** A table's columns as `user` sees them: without the ones hidden from their role (AC-25). */
export async function getVisibleProps(user: CurrentUser, databasePageId: string): Promise<Prop[]> {
  const [props, hidden] = await Promise.all([getProps(databasePageId), hiddenPropIds(user, databasePageId)]);
  return withoutHidden(props, hidden);
}

/**
 * Everything the table view needs. `page` must come from requirePage, so access is already checked.
 * ponytail: loads every row at once; page through rows (keyset on position) past a few thousand.
 */
export async function getDatabase(user: CurrentUser, page: { id: string; props?: Record<string, unknown> | null }) {
  const [allProps, rows, people, hidden] = await Promise.all([
    getProps(page.id),
    db
      .select({
        id: pages.id,
        title: pages.title,
        iconEmoji: pages.iconEmoji,
        props: pages.props,
        computed: pages.computed,
        createdAt: pages.createdAt,
        createdBy: pages.createdBy,
        editedAt: pages.lastEditedAt,
        editedBy: pages.lastEditedBy,
        number: pages.rowNumber,
      })
      .from(pages)
      .where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt)))
      .orderBy(sql`${pages.position} collate "C"`),
    workspacePeople(user),
    hiddenPropIds(user, page.id),
  ]);
  const props = withoutHidden(allProps, hidden);
  // `note`: a template's callout shown above the table (the salary template's privacy line), kept in the table page's props.
  const note = typeof page.props?.note === "string" ? page.props.note : null;
  const out = stripHidden(rows.map((r) => ({ ...r, props: r.props ?? {}, computed: r.computed ?? {} })), hidden).map(({ createdAt, createdBy, editedAt, editedBy, number, ...r }): Row & { iconEmoji: string | null } => ({
    ...r,
    props: r.props ?? {},
    computed: r.computed ?? {},
    meta: { createdAt: createdAt.toISOString(), createdBy, editedAt: editedAt?.toISOString() ?? null, editedBy, number },
  }));
  await attachLinks(user, props, out);
  return { props, rows: await withReadValues(user, page.id, out, props, people), people, note };
}

/**
 * Open comment threads per row, read from each row's stored doc (rows are pages with their own comments).
 * Counts are cached per doc by updated_at (in-process, survives HMR), so only docs changed since the last load are decoded:
 * the cost is one light query (id + updated_at) plus decoding what changed, not every row's Yjs state.
 * ponytail: per-process cache; a count column kept by collab would also survive restarts.
 */
const commentCache: Map<string, { at: number; n: number }> = ((globalThis as { __pbsCommentCounts?: Map<string, { at: number; n: number }> }).__pbsCommentCounts ??= new Map());
export async function rowCommentCounts(rowIds: string[]): Promise<Record<string, number>> {
  if (!rowIds.length) return {};
  const stamps = await db.select({ id: schema.pageDocs.pageId, at: schema.pageDocs.updatedAt }).from(schema.pageDocs).where(inArray(schema.pageDocs.pageId, rowIds));
  const stale = stamps.filter((d) => commentCache.get(d.id)?.at !== d.at.getTime());
  if (stale.length) {
    const docs = await db.select({ id: schema.pageDocs.pageId, state: schema.pageDocs.state, at: schema.pageDocs.updatedAt }).from(schema.pageDocs).where(inArray(schema.pageDocs.pageId, stale.map((d) => d.id)));
    for (const d of docs) commentCache.set(d.id, { at: d.at.getTime(), n: threadsOf(d.state).filter((t) => !t.resolved).length });
  }
  return Object.fromEntries(stamps.map((d) => [d.id, commentCache.get(d.id)?.n ?? 0]).filter(([, n]) => n));
}

/** When the page is a row of a database: the database's columns and the people to pick from. */
export async function getRowContext(user: CurrentUser, page: { id: string; parentId: string | null; props: Record<string, unknown> | null }) {
  if (!page.parentId) return null;
  const [parent] = await db.select({ id: pages.id, kind: pages.kind, title: pages.title }).from(pages).where(eq(pages.id, page.parentId));
  if (parent?.kind !== "database") return null;
  const [allProps, people, [row], hidden] = await Promise.all([
    getProps(parent.id),
    workspacePeople(user),
    // Formula results and the auto properties (created/edited, unique ID) for the row's own page.
    db
      .select({ computed: pages.computed, createdAt: pages.createdAt, createdBy: pages.createdBy, editedAt: pages.lastEditedAt, editedBy: pages.lastEditedBy, number: pages.rowNumber })
      .from(pages)
      .where(eq(pages.id, page.id)),
    hiddenPropIds(user, parent.id),
  ]);
  const props = withoutHidden(allProps, hidden);
  const values: Record<string, unknown> = stripValues({ ...(page.props ?? {}) }, hidden);
  await attachLinks(user, props, [{ id: page.id, props: values }]);
  const meta = row && { createdAt: row.createdAt.toISOString(), createdBy: row.createdBy, editedAt: row.editedAt?.toISOString() ?? null, editedBy: row.editedBy, number: row.number };
  const [fresh] = await withReadValues(user, parent.id, [{ id: page.id, title: "", props: values, computed: stripValues(row?.computed ?? {}, hidden), meta: meta! }], props, people);
  // A derived title (a non-text title column or a template) is read-only on the row page; its heading can show the raw values.
  const primary = primaryOf(props);
  const ctx = { people: new Map(people.map((p) => [p.id, { name: p.name }])) };
  const titleLock = isDerived(primary) ? { from: primary!.config?.title?.template ? "the table's title template" : `the ${primary!.name} column`, raw: primary!.config?.title?.heading === "raw" ? deriveTitle({ id: page.id, title: "", props: values, computed: fresh?.computed ?? stripValues(row?.computed ?? {}, hidden), meta }, props, ctx, { raw: true }) : null } : null;
  // A row shared on its own doesn't name the table it sits in, or link to it.
  const closed = !(await (await import("./pages")).openPageIds(user, [parent.id])).has(parent.id);
  return { database: { id: parent.id, title: closed ? "" : parent.title, closed }, props, values, computed: fresh?.computed ?? stripValues(row?.computed ?? {}, hidden), meta, people, titleLock };
}

/** Saved table templates in my workspace, newest first. */
export async function listTemplates(user: CurrentUser) {
  return (await workspaceTemplates(user.workspaceId)).tables.map((t) => ({ id: t.id, name: t.name, description: t.description, createdBy: t.createdBy }));
}

/*
 * Copy of a page tree (PBS-7.2.1). Lives outside actions.ts ("use server") so it can take a transaction and be
 * tested against Postgres; duplicatePage checks access and calls it.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { remapViewSpec } from "@/lib/db-templates";
import { remapDocRefs } from "@/lib/doc-refs";
import { remapIds } from "@/lib/props/registry";
import type { db as Db } from "./db";
import { schema } from "./db";
import { nextRowNumbers, tableNotify } from "./table-engine";

const { pages, pageDocs } = schema;
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0];

/** Copies the page and its live subpages (titles, icons, covers, options, bodies, tables with their columns and rows) right after the original. Returns the copy's id. */
export async function copyPageTree(tx: Tx, userId: string, root: typeof pages.$inferSelect): Promise<string> {
  const tree = await tx.execute<{ id: string }>(sql`
    with recursive sub as (select id, 0 as d from pages where id = ${root.id}
      union all select p.id, sub.d + 1 from pages p join sub on p.parent_id = sub.id where p.deleted_at is null)
    select id from sub order by d`);
  const ids = [...tree].map((r) => r.id);
  const src = await tx.select().from(pages).where(inArray(pages.id, ids));
  const docs = await tx.select().from(pageDocs).where(inArray(pageDocs.pageId, ids));
  const newId = new Map(ids.map((id) => [id, crypto.randomUUID()]));
  // Tables in the copy get their own columns; their rows' values move onto the new column ids.
  const dbIds = src.filter((p) => p.kind === "database").map((p) => p.id);
  const cols = dbIds.length ? await tx.select().from(schema.databaseProps).where(inArray(schema.databaseProps.databasePageId, dbIds)) : [];
  const newCol = new Map(cols.map((c) => [c.id, crypto.randomUUID()]));
  const remap = (props: Record<string, unknown> | null) => (props ? Object.fromEntries(Object.entries(props).map(([k, v]) => [newCol.get(k) ?? k, v])) : props);
  // Dashboards in the copy get their own linked views (database_views hosted on them); widgets point at the copies.
  // M3: so do linked views and inline tables in page bodies (synced blocks' pages included); the copied docs point at them.
  const hosted = await tx.select().from(schema.databaseViews).where(inArray(schema.databaseViews.hostPageId, ids));
  const newView = new Map(hosted.map((v) => [v.id, crypto.randomUUID()]));
  const remapWidgets = (props: Record<string, unknown> | null) =>
    props && Array.isArray(props.widgets)
      ? { ...props, widgets: props.widgets.map((w: { viewId?: string | null }) => (w?.viewId && newView.has(w.viewId) ? { ...w, viewId: newView.get(w.viewId) } : w)) }
      : props;
  // 1D: columns (formula ASTs and deps remapped through the registry) and shared views are inserted after the pages they belong to.
  const copyTables = async () => {
    // A restricted page stays restricted in the copy (a salary table must not open up), and its copier keeps full access.
    const locked = src.filter((p) => p.accessRestricted).map((p) => ({ pageId: newId.get(p.id)!, userId, level: "full" as const, createdBy: userId }));
    if (locked.length) await tx.insert(schema.pageShares).values(locked);
    if (!cols.length) return;
    await tx.insert(schema.databaseProps).values(cols.map((c) => ({ ...c, id: newCol.get(c.id)!, databasePageId: newId.get(c.databasePageId)!, config: remapIds(c.config, newCol), createdAt: undefined })));
    const views = await tx.select().from(schema.databaseViews).where(and(inArray(schema.databaseViews.databasePageId, dbIds), isNull(schema.databaseViews.hostPageId), isNull(schema.databaseViews.ownerId)));
    if (views.length) await tx.insert(schema.databaseViews).values(views.map((v) => ({ ...v, id: undefined, databasePageId: newId.get(v.databasePageId)!, spec: remapViewSpec(v.spec, newCol), createdBy: userId, createdAt: undefined, updatedAt: undefined })));
  };
  const [next] = await tx
    .select({ p: pages.position })
    .from(pages)
    .where(and(root.parentId ? eq(pages.parentId, root.parentId) : isNull(pages.parentId), root.teamspaceId ? eq(pages.teamspaceId, root.teamspaceId) : eq(pages.ownerId, root.ownerId!), isNull(pages.deletedAt), sql`${pages.position} collate "C" > ${root.position} collate "C"`))
    .orderBy(sql`${pages.position} collate "C"`)
    .limit(1);
  // 7.2.1: a copied row sits in the same table as the original, so it takes the table's next number (row numbers are unique per table).
  // Pages below the root move under copied parents, so their numbers stay free.
  const rootNumber = root.rowNumber !== null && root.parentId ? (await nextRowNumbers(tx, root.parentId, 1))[0] : root.rowNumber;
  const now = new Date();
  await tx.insert(pages).values(
    ids.map((id) => {
      const s = src.find((p) => p.id === id)!;
      const isRoot = id === root.id;
      return {
        id: newId.get(id)!,
        workspaceId: s.workspaceId,
        teamspaceId: s.teamspaceId,
        ownerId: s.ownerId,
        parentId: isRoot ? s.parentId : newId.get(s.parentId!)!,
        title: isRoot ? `${s.title || "Untitled"} (copy)` : s.title,
        iconEmoji: s.iconEmoji,
        kind: s.kind,
        props: s.kind === "dashboard" ? remapWidgets(s.props) : remap(s.props),
        computed: remap(s.computed),
        rowNumber: isRoot ? rootNumber : s.rowNumber,
        accessRestricted: s.accessRestricted,
        pageOptions: s.pageOptions,
        coverUrl: s.coverUrl,
        coverPosition: s.coverPosition,
        position: isRoot ? generateKeyBetween(root.position, next?.p ?? null) : s.position,
        createdBy: userId,
        lastEditedBy: userId,
        lastEditedAt: now,
      };
    }),
  );
  const refs = new Map([...newId, ...newView]);
  if (docs.length) await tx.insert(pageDocs).values(docs.map((d) => ({ pageId: newId.get(d.pageId)!, state: remapDocRefs(d.state, refs) })));
  await copyTables();
  if (hosted.length)
    await tx.insert(schema.databaseViews).values(
      hosted.map((v) => {
        const inCopy = newId.has(v.databasePageId);
        return { ...v, id: newView.get(v.id)!, hostPageId: newId.get(v.hostPageId!)!, databasePageId: newId.get(v.databasePageId) ?? v.databasePageId, spec: inCopy ? remapViewSpec(v.spec, newCol) : v.spec, createdBy: userId, createdAt: undefined, updatedAt: undefined };
      }),
    );
  if (root.parentId) await tableNotify(tx, root.parentId); // 7.2.15: a duplicated row shows on every open screen
  return newId.get(root.id)!;
}

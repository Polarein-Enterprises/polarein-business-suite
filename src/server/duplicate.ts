/*
 * Copy of a page tree (PBS-7.2.1). Lives outside actions.ts ("use server") so it can take a transaction and be
 * tested against Postgres; duplicatePage checks access and calls it.
 */
import type { PropConfig } from "@/lib/props/types";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { remapViewSpec } from "@/lib/db-templates";
import { remapDocRefs, stripComments } from "@/lib/doc-refs";
import { remapIds } from "@/lib/props/registry";
import { hiddenPropIds } from "./hidden-props";
import type { db as Db } from "./db";
import { schema } from "./db";
import { nextRowNumbers, tableNotify } from "./table-engine";

const { pages, pageDocs } = schema;
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0];

/**
 * 7.1 Make a copy (Google-style). Without options it is Duplicate: right after the original, "(copy)", everything.
 * `dest` puts the copy elsewhere (the copier becomes its owner), `subpages: false` leaves out subpages (a table's rows too;
 * tables and synced blocks inside the page body come along so its embeds still work), `comments: false` drops comment
 * threads and their highlights, and `sharing` carries the original's shares and its two sharing settings over.
 */
export type CopyOptions = {
  title?: string;
  dest?: { teamspaceId: string | null; parentId: string | null };
  subpages?: boolean;
  comments?: boolean;
  sharing?: boolean;
  /** The person copying. With it, every page they couldn't open at view is left out together with its branch. */
  viewer?: import("./session").CurrentUser;
  /** "Share with the same people": the highest role the copier may hand out, and whether guests may be included (and up to which role). */
  grant?: { full: boolean; guestMax: "view" | "comment" | "edit" | null };
};

/** Copies the page and its live subpages (titles, icons, covers, options, bodies, tables with their columns and rows) right after the original. Returns the copy's id. */
export async function copyPageTree(tx: Tx, userId: string, root: typeof pages.$inferSelect, opts: CopyOptions = {}): Promise<string> {
  const subpages = opts.subpages !== false;
  // Without subpages only the page itself is copied (a table's rows, child tables and synced blocks stay behind).
  const tree = await tx.execute<{ id: string; parent_id: string | null }>(sql`
    with recursive sub as (select id, parent_id, 0 as d from pages where id = ${root.id}
      union all select p.id, p.parent_id, sub.d + 1 from pages p join sub on p.parent_id = sub.id where ${subpages} and p.deleted_at is null)
    select id, parent_id from sub order by d`);
  const all = [...tree];
  const keep = opts.viewer ? await (await import("./relations")).pruneToViewable(opts.viewer, all.map((r) => ({ id: r.id, parentId: r.parent_id })), root.id) : null;
  const ids = all.map((r) => r.id).filter((id) => !keep || keep.has(id));
  const src = await tx.select().from(pages).where(inArray(pages.id, ids));
  const docs = await tx.select().from(pageDocs).where(inArray(pageDocs.pageId, ids));
  const newId = new Map(ids.map((id) => [id, crypto.randomUUID()]));
  // Elsewhere the copy takes its new home's access, unless "share with the same people" keeps the page's own settings.
  const home = opts.dest ? { teamspaceId: opts.dest.teamspaceId, ownerId: opts.dest.teamspaceId ? null : userId } : { teamspaceId: root.teamspaceId, ownerId: root.ownerId };
  const parentId = opts.dest ? opts.dest.parentId : root.parentId;
  const restricted = (p: typeof pages.$inferSelect) => p.accessRestricted && (p.id !== root.id || !opts.dest || Boolean(opts.sharing));
  // Tables in the copy get their own columns; their rows' values move onto the new column ids.
  const dbIds = src.filter((p) => p.kind === "database").map((p) => p.id);
  // 7.6 AC-25: a copy made by someone leaves out the columns hidden from them, with their values.
  const hidden = opts.viewer ? await hiddenPropIds(opts.viewer) : new Set<string>();
  const cols = dbIds.length ? (await tx.select().from(schema.databaseProps).where(inArray(schema.databaseProps.databasePageId, dbIds))).filter((c) => !hidden.has(c.id)) : [];
  const newCol = new Map(cols.map((c) => [c.id, crypto.randomUUID()]));
  const remap = (props: Record<string, unknown> | null) => (props ? Object.fromEntries(Object.entries(props).filter(([k]) => !hidden.has(k)).map(([k, v]) => [newCol.get(k) ?? k, v])) : props);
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
    const locked = src.filter((p) => restricted(p)).map((p) => ({ pageId: newId.get(p.id)!, userId, level: "full" as const, createdBy: userId }));
    if (locked.length) await tx.insert(schema.pageShares).values(locked);
    if (!cols.length) return;
    // TB-5: a relation whose other end isn't in the copy turns into a text field (its links aren't copied); a pair copied together points at the copies.
    const inCopy = (c: (typeof cols)[number]) => {
      const rel = c.type === "relation" ? (c.config as PropConfig).relation : undefined;
      return rel ? newId.has(rel.databaseId) && Boolean(rel.pairedPropId && newCol.has(rel.pairedPropId)) : true;
    };
    await tx.insert(schema.databaseProps).values(
      cols.map((c) => {
        const base = { ...c, id: newCol.get(c.id)!, databasePageId: newId.get(c.databasePageId)!, createdAt: undefined };
        if (c.type === "relation" && !inCopy(c)) return { ...base, type: "text" as const, options: [], config: (c.config as PropConfig).icon ? { icon: (c.config as PropConfig).icon } : {} };
        const config = remapIds(c.config as PropConfig, newCol);
        if (c.type === "relation" && config.relation) config.relation = { ...config.relation, databaseId: newId.get(config.relation.databaseId)! };
        return { ...base, config };
      }),
    );
    const views = await tx.select().from(schema.databaseViews).where(and(inArray(schema.databaseViews.databasePageId, dbIds), isNull(schema.databaseViews.hostPageId), isNull(schema.databaseViews.ownerId)));
    if (views.length) await tx.insert(schema.databaseViews).values(views.map((v) => ({ ...v, id: undefined, databasePageId: newId.get(v.databasePageId)!, spec: remapViewSpec(v.spec, newCol), createdBy: userId, createdAt: undefined, updatedAt: undefined })));
  };
  const siblings = and(parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId), home.teamspaceId ? eq(pages.teamspaceId, home.teamspaceId) : eq(pages.ownerId, home.ownerId!), isNull(pages.deletedAt));
  // Right after the original; in a new place, last.
  const [next] = opts.dest
    ? []
    : await tx.select({ p: pages.position }).from(pages).where(and(siblings, sql`${pages.position} collate "C" > ${root.position} collate "C"`)).orderBy(sql`${pages.position} collate "C"`).limit(1);
  const [last] = opts.dest ? await tx.select({ p: pages.position }).from(pages).where(siblings).orderBy(sql`${pages.position} collate "C" desc`).limit(1) : [];
  // 7.2.1: a copied row sits in the same table as the original, so it takes the table's next number (row numbers are unique per table).
  // Pages below the root move under copied parents, so their numbers stay free.
  const rootNumber = root.rowNumber !== null && parentId ? (await nextRowNumbers(tx, parentId, 1))[0] : root.rowNumber;
  const now = new Date();
  await tx.insert(pages).values(
    ids.map((id) => {
      const s = src.find((p) => p.id === id)!;
      const isRoot = id === root.id;
      return {
        id: newId.get(id)!,
        workspaceId: s.workspaceId,
        teamspaceId: home.teamspaceId,
        ownerId: home.ownerId,
        parentId: isRoot ? parentId : newId.get(s.parentId!)!,
        title: isRoot ? (opts.title ?? `${s.title || "Untitled"} (copy)`) : s.title,
        iconEmoji: s.iconEmoji,
        kind: s.kind,
        props: s.kind === "dashboard" ? remapWidgets(s.props) : remap(s.props),
        computed: remap(s.computed),
        rowNumber: isRoot ? rootNumber : s.rowNumber,
        accessRestricted: restricted(s),
        editorsCanShare: opts.sharing ? s.editorsCanShare : false,
        viewersCanDownload: opts.sharing ? s.viewersCanDownload : true,
        pageOptions: s.pageOptions,
        coverUrl: s.coverUrl,
        coverPosition: s.coverPosition,
        position: isRoot ? (opts.dest ? generateKeyBetween(last?.p ?? null, null) : generateKeyBetween(root.position, next?.p ?? null)) : s.position,
        createdBy: userId,
        lastEditedBy: userId,
        lastEditedAt: now,
      };
    }),
  );
  const refs = new Map([...newId, ...newView]);
  if (docs.length) await tx.insert(pageDocs).values(docs.map((d) => ({ pageId: newId.get(d.pageId)!, state: opts.comments === false ? stripComments(remapDocRefs(d.state, refs)) : remapDocRefs(d.state, refs) })));
  // 7.5: Drive links resolve only through a drive_link_pages row, so the copy needs the same rows as the original.
  const held = await tx.select().from(schema.driveLinkPages).where(inArray(schema.driveLinkPages.pageId, ids));
  if (held.length) await tx.insert(schema.driveLinkPages).values(held.map((h) => ({ linkId: h.linkId, pageId: newId.get(h.pageId)!, workspaceId: h.workspaceId }))).onConflictDoNothing();
  await copyTables();
  if (opts.sharing) {
    // The same people at the same roles (ended shares stay behind); the copier owns the copy, so no share for them.
    const shares = await tx.select().from(schema.pageShares).where(and(inArray(schema.pageShares.pageId, ids), sql`(${schema.pageShares.expiresAt} is null or ${schema.pageShares.expiresAt} > now())`));
    // Not the copier, not guests unless the organisation allows them (and then within its client maximum), nothing above the copier's own reach.
    const guests = new Set(shares.length ? (await tx.select({ id: schema.users.id }).from(schema.users).where(and(inArray(schema.users.id, shares.map((x) => x.userId).filter((u): u is string => Boolean(u))), eq(schema.users.role, "guest")))).map((g) => g.id) : []);
    const order = ["view", "comment", "edit", "full"];
    const rows = shares.filter(
      (x) =>
        x.userId !== userId &&
        (opts.grant?.full || x.level !== "full") &&
        !(x.userId && guests.has(x.userId) && (!opts.grant?.guestMax || order.indexOf(x.level) > order.indexOf(opts.grant.guestMax))),
    );
    if (rows.length) await tx.insert(schema.pageShares).values(rows.map((x) => ({ pageId: newId.get(x.pageId)!, userId: x.userId, teamspaceId: x.teamspaceId, workspaceWide: x.workspaceWide, level: x.level, expiresAt: x.expiresAt, createdBy: userId }))).onConflictDoNothing();
  }
  if (hosted.length)
    await tx.insert(schema.databaseViews).values(
      hosted.map((v) => {
        const inCopy = newId.has(v.databasePageId);
        return { ...v, id: newView.get(v.id)!, hostPageId: newId.get(v.hostPageId!)!, databasePageId: newId.get(v.databasePageId) ?? v.databasePageId, spec: inCopy ? remapViewSpec(v.spec, newCol) : v.spec, createdBy: userId, createdAt: undefined, updatedAt: undefined };
      }),
    );
  if (parentId) await tableNotify(tx, parentId); // 7.2.15: a duplicated row shows on every open screen
  return newId.get(root.id)!;
}

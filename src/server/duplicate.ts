/*
 * Copy of a page tree (PBS-7.2.1). Lives outside actions.ts ("use server") so it can take a transaction and be
 * tested against Postgres; duplicatePage checks access and calls it.
 */
import { randomBytes } from "node:crypto";
import type { PropConfig } from "@/lib/props/types";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { remapViewSpec } from "@/lib/db-templates";
import { remapDocRefs, stripComments } from "@/lib/doc-refs";
import { remapIds } from "@/lib/props/registry";
import { AUDIENCES, hiddenForAudience, hiddenPropIds } from "./hidden-props";
import type { db as Db } from "./db";
import { schema } from "./db";
import { lockRows, nextRowNumbers, rowsChanged, tableNotify } from "./table-engine";
import { homeUnder } from "./page-tree";
import { AppError } from "./app-error";
import { copyFileRows, linkedFiles, relinkDoc, relinkValue } from "./file-rows";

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
  /** With `dest`: a restricted original stays restricted, as it does beside the original. */
  keepRestricted?: boolean;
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
  await lockRows(tx, root.workspaceId); // row numbers, links and totals are written below
  // Read again under the lock: the original, or the page the copy goes under, may have moved or gone to Trash meanwhile.
  const [fresh] = await tx.select({ parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, root.id));
  if (!fresh || (fresh.deletedAt && !root.deletedAt)) throw new AppError("CONFLICT", "That page is in Trash.");
  const under = opts.dest?.parentId ? await homeUnder(tx, opts.dest.parentId) : null;
  const moved = opts.dest ? under && under.teamspaceId !== opts.dest.teamspaceId : fresh.teamspaceId !== root.teamspaceId || fresh.ownerId !== root.ownerId;
  if (moved) throw new AppError("CONFLICT", "That page just moved. Try again.");
  root = { ...root, parentId: fresh.parentId };
  // Without subpages only the page itself is copied (a table's rows, child tables and synced blocks stay behind).
  const tree = await tx.execute<{ id: string; parent_id: string | null }>(sql`
    with recursive sub as (select id, parent_id, 0 as d from pages where id = ${root.id}
      union all select p.id, p.parent_id, sub.d + 1 from pages p join sub on p.parent_id = sub.id where ${subpages} and p.deleted_at is null) cycle id set is_cycle using path
    select id, parent_id from sub where not is_cycle order by d`);
  const all = [...tree];
  const keep = opts.viewer ? await (await import("./relations")).pruneToViewable(opts.viewer, all.map((r) => ({ id: r.id, parentId: r.parent_id })), root.id) : null;
  const ids = all.map((r) => r.id).filter((id) => !keep || keep.has(id));
  const src = await tx.select().from(pages).where(inArray(pages.id, ids));
  if (src.some((p) => p.kind === "database" && "pending" in (p.pageOptions ?? {}))) throw new AppError("CONFLICT", "A table in here is still being updated. Try again in a moment.");
  const docs = await tx.select().from(pageDocs).where(inArray(pageDocs.pageId, ids));
  const newId = new Map(ids.map((id) => [id, crypto.randomUUID()]));
  // Elsewhere the copy takes its new home's access, unless "share with the same people" keeps the page's own settings.
  const home = under ?? (opts.dest ? { teamspaceId: opts.dest.teamspaceId, ownerId: opts.dest.teamspaceId ? null : userId } : { teamspaceId: root.teamspaceId, ownerId: root.ownerId });
  const parentId = opts.dest ? opts.dest.parentId : root.parentId;
  const restricted = (p: typeof pages.$inferSelect) => p.accessRestricted && (p.id !== root.id || !opts.dest || Boolean(opts.sharing || opts.keepRestricted));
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
      return rel?.databaseId ? newId.has(rel.databaseId) && (!rel.pairedPropId || newCol.has(rel.pairedPropId)) : true;
    };
    // 7.6 AC-25: a copy may stop reading what hid a column (a rollup turned plain, a formula whose relation became
    // Text), so whoever can't see the original gets that on the copy itself.
    const not = await Promise.all(AUDIENCES.map(async (a) => [a, await hiddenForAudience(a, root.workspaceId)] as const));
    await tx.insert(schema.databaseProps).values(
      cols.map((col) => {
        const c = { ...col, hiddenFrom: not.flatMap(([a, hidden]) => (hidden.has(col.id) ? [a] : [])) };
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
  const bodies = docs.map((d) => ({ pageId: d.pageId, state: opts.comments === false ? stripComments(d.state) : d.state }));
  // R34-6: the copy's files get rows of their own (only those a copied page holds).
  const linked = linkedFiles(...src.flatMap((p) => [remap(p.props), remap(p.computed), p.coverUrl]), ...bodies.map((d) => d.state));
  const own = await copyFileRows(tx, userId, root.workspaceId, linked, newId);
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
        props: relinkValue(s.kind === "dashboard" ? remapWidgets(s.props) : remap(s.props), own.map),
        computed: relinkValue(remap(s.computed), own.map),
        rowNumber: isRoot ? rootNumber : s.rowNumber,
        accessRestricted: restricted(s),
        editorsCanShare: opts.sharing ? s.editorsCanShare : false,
        viewersCanDownload: opts.sharing ? s.viewersCanDownload : true,
        pageOptions: s.pageOptions,
        coverUrl: relinkValue(s.coverUrl, own.map),
        coverPosition: s.coverPosition,
        position: isRoot ? (opts.dest ? generateKeyBetween(last?.p ?? null, null) : generateKeyBetween(root.position, next?.p ?? null)) : s.position,
        createdBy: userId,
        lastEditedBy: userId,
        lastEditedAt: now,
      };
    }),
  );
  await own.add();
  const refs = new Map([...newId, ...newView, ...newCol]);
  if (bodies.length) await tx.insert(pageDocs).values(bodies.map((d) => ({ pageId: newId.get(d.pageId)!, state: relinkDoc(remapDocRefs(d.state, refs), own.map) })));
  // 7.5: Drive links resolve only through a drive_link_pages row, so the copy needs the same rows as the original.
  const held = await tx.select().from(schema.driveLinkPages).where(inArray(schema.driveLinkPages.pageId, ids));
  if (held.length) await tx.insert(schema.driveLinkPages).values(held.map((h) => ({ linkId: h.linkId, pageId: newId.get(h.pageId)!, workspaceId: h.workspaceId }))).onConflictDoNothing();
  await copyTables();
  await copyLinks(tx, { userId, ids, newId, cols, newCol, src, viewer: opts.viewer });
  if (dbIds.length) await copyForms(tx, userId, dbIds, newId, newCol, await copyRowTemplates(tx, userId, dbIds, newId, newCol));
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
    if (rows.length) await tx.insert(schema.pageShares).values(rows.map((x) => ({ pageId: newId.get(x.pageId)!, userId: x.userId, teamspaceId: x.teamspaceId, teamId: x.teamId, workspaceWide: x.workspaceWide, level: x.level, expiresAt: x.expiresAt, createdBy: userId }))).onConflictDoNothing();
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

type Copy = {
  userId: string;
  ids: string[];
  newId: Map<string, string>;
  cols: (typeof schema.databaseProps.$inferSelect)[];
  newCol: Map<string, string>;
  src: (typeof pages.$inferSelect)[];
  viewer?: CopyOptions["viewer"];
};

/**
 * TB-1 logic 15: the copied rows keep their links. Both ends copied: the copy links the copies. A table copied without the
 * other end: the column became Text above and holds the linked titles. A row copied on its own (same table, same columns):
 * it links the same rows, and they link it back, unless their side holds one link only and already points at the original.
 */
async function copyLinks(tx: Tx, c: Copy) {
  const { rowLinks, objectLinks, databaseProps } = schema;
  const links = await tx.select().from(rowLinks).where(inArray(rowLinks.fromRowId, c.ids)).orderBy(sql`${rowLinks.position} collate "C"`);
  const objects = await tx.select().from(objectLinks).where(inArray(objectLinks.fromRowId, c.ids));
  const tableCopied = new Set(c.cols.map((x) => x.id));
  const copied = (propId: string) => c.newCol.get(propId);
  const props = links.length ? await tx.select().from(databaseProps).where(inArray(databaseProps.id, [...new Set(links.map((l) => l.propId))])) : [];
  const relationOf = new Map(props.map((p) => [p.id, (p.config as PropConfig).relation]));
  const paired = [...relationOf.values()].flatMap((r) => (r?.pairedPropId ? [r.pairedPropId] : []));
  const pairOf = new Map((paired.length ? await tx.select().from(databaseProps).where(inArray(databaseProps.id, paired)) : []).map((p) => [p.id, (p.config as PropConfig).relation]));

  const add: (typeof rowLinks.$inferInsert)[] = [];
  const titled = new Map<string, string[]>(); // "row column" whose links turned into text
  for (const l of links) {
    const from = c.newId.get(l.fromRowId)!;
    const rel = relationOf.get(l.propId);
    if (tableCopied.has(l.propId)) {
      const prop = copied(l.propId)!;
      // Its other end is in the copy too: point at the copy (a pair's two sides are both walked, so no mirror here).
      if (c.newId.has(l.toRowId) && rel?.databaseId && c.newId.has(rel.databaseId)) add.push({ propId: prop, fromRowId: from, toRowId: c.newId.get(l.toRowId)!, position: l.position, createdBy: c.userId });
      else if (!rel?.databaseId || !c.newId.has(rel.databaseId)) {
        const k = `${from} ${prop}`;
        titled.set(k, [...(titled.get(k) ?? []), l.toRowId]);
      }
      continue;
    }
    // A column of a table that isn't being copied: only a row (or page) copy reaches here.
    const other = rel?.pairedPropId ? pairOf.get(rel.pairedPropId) : undefined;
    const toCopy = c.newId.get(l.toRowId);
    if (toCopy) add.push({ propId: l.propId, fromRowId: from, toRowId: toCopy, position: l.position, createdBy: c.userId });
    else if (other?.limit !== 1) {
      add.push({ propId: l.propId, fromRowId: from, toRowId: l.toRowId, position: l.position, createdBy: c.userId });
      if (rel?.pairedPropId && other) add.push({ propId: rel.pairedPropId, fromRowId: l.toRowId, toRowId: from, position: l.position, createdBy: c.userId });
    }
  }
  if (add.length) await tx.insert(rowLinks).values(add).onConflictDoNothing();
  const keptObjects = objects.filter((o) => !tableCopied.has(o.propId) || copied(o.propId));
  if (keptObjects.length) await tx.insert(objectLinks).values(keptObjects.map((o) => ({ ...o, id: undefined, createdAt: undefined, propId: copied(o.propId) ?? o.propId, fromRowId: c.newId.get(o.fromRowId)!, createdBy: c.userId }))).onConflictDoNothing();

  if (titled.size) {
    const targets = await tx.select().from(pages).where(and(inArray(pages.id, [...new Set([...titled.values()].flat())]), isNull(pages.deletedAt)));
    const seen = c.viewer ? await (await import("./relations")).viewableRowIds(c.viewer, targets.map((t) => ({ id: t.id, parentId: t.parentId, accessRestricted: t.accessRestricted }))) : null;
    const title = new Map(targets.filter((t) => !seen || seen.has(t.id)).map((t) => [t.id, t.title || "Untitled"]));
    for (const [k, to] of titled) {
      const [row, prop] = k.split(" ");
      const text = to.flatMap((id) => title.get(id) ?? []).join(", ");
      if (text) await tx.update(pages).set({ props: sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${prop}::text, ${text}::text)` }).where(eq(pages.id, row));
    }
  }

  // TB-1 logic 15: a rollup over a relation that became Text keeps its last values as a plain column.
  const gone = new Set(c.cols.filter((x) => x.type === "relation" && (x.config as PropConfig).relation?.databaseId && !c.newId.has((x.config as PropConfig).relation!.databaseId!)).map((x) => x.id));
  for (const x of c.cols.filter((x) => x.type === "rollup" && gone.has((x.config as PropConfig).rollup?.relationPropId ?? ""))) {
    const rows = c.src.filter((p) => p.parentId === x.databasePageId);
    const values = rows.map((r) => r.computed?.[x.id]);
    const number = values.every((v) => v === undefined || v === null || typeof v === "number");
    const id = c.newCol.get(x.id)!;
    await tx.update(databaseProps).set({ type: number ? "number" : "text", config: {}, options: [] }).where(eq(databaseProps.id, id));
    for (const [i, r] of rows.entries()) {
      const v = values[i];
      if (v === undefined || v === null || !c.newId.has(r.id)) continue;
      const plain = number || typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : JSON.stringify(v);
      await tx.update(pages).set({ props: sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${id}::text, ${JSON.stringify(plain)}::jsonb)`, computed: sql`computed - ${id}::text` }).where(eq(pages.id, c.newId.get(r.id)!));
    }
  }

  // Totals: the copies' own, and those of the rows that now have one more link.
  if (links.length) await rowsChanged(tx, c.ids.map((id) => c.newId.get(id)!));
}

/** A copied table keeps its row templates. ponytail: a default tied to one view becomes no default (the views get new ids). */
async function copyRowTemplates(tx: Tx, userId: string, dbIds: string[], newId: Map<string, string>, newCol: Map<string, string>) {
  const { rowTemplates } = schema;
  const list = await tx.select().from(rowTemplates).where(inArray(rowTemplates.databasePageId, dbIds));
  const ids = new Map(list.map((t) => [t.id, crypto.randomUUID()]));
  if (!list.length) return ids;
  await tx.insert(rowTemplates).values(
    list.map((t) => ({
      ...t,
      id: ids.get(t.id)!,
      databasePageId: newId.get(t.databasePageId)!,
      defaults: Object.fromEntries(Object.entries(t.defaults).map(([k, v]) => [newCol.get(k) ?? k, v])),
      contentPageId: t.contentPageId ? (newId.get(t.contentPageId) ?? t.contentPageId) : null,
      isDefault: t.viewId ? false : t.isDefault,
      viewId: null,
      createdBy: userId,
      createdAt: undefined,
    })),
  );
  return ids;
}

/** TB-1 (15): forms come along as drafts, each with its own link and no answers yet. */
async function copyForms(tx: Tx, userId: string, dbIds: string[], newId: Map<string, string>, newCol: Map<string, string>, newTemplate: Map<string, string>) {
  const { databaseForms: f } = schema;
  const list = await tx.select().from(f).where(and(inArray(f.databasePageId, dbIds), isNull(f.deletedAt)));
  if (!list.length) return;
  await tx.insert(f).values(
    list.map((form) => ({
      ...form,
      id: undefined,
      databasePageId: newId.get(form.databasePageId)!,
      token: randomBytes(24).toString("base64url"),
      // A column that didn't come along (hidden from the copier) is left out of the form too.
      fields: form.fields.flatMap((x) => {
        const propId = newCol.get(String(x.propId));
        return propId ? [{ ...x, propId }] : [];
      }),
      rowTemplateId: form.rowTemplateId ? (newTemplate.get(form.rowTemplateId) ?? null) : null,
      status: "draft" as const,
      enabled: false,
      submissionsCount: 0,
      opensAt: null,
      createdBy: userId,
      createdAt: undefined,
      updatedAt: undefined,
    })),
  );
}

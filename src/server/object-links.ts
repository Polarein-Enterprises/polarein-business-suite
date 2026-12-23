import "server-only";
/*
 * 7.2.5 object links (Aman, 18 Dec 2026): a relation field with `config.links.kinds` links pages, tables, rows,
 * dashboards, meetings (all `pages`, kept in row_links) and teamspaces and people (object_links). One-way: no
 * back-links are written on the target. Same rules as TB-5 for access, Trash (hidden, back on restore), the 500-link cap
 * and moves (links are by id).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { generateNKeysBetween } from "fractional-indexing";
import { isClient } from "@/lib/access";
import { OBJECT_KINDS, pageObjectKind, parseKinds, type ObjectKind } from "@/lib/object-links";
import type { Prop } from "@/lib/props/types";
import { db, schema } from "./db";
import { AppError, myTeamspaceIds } from "./pages";
import { LINK_CAP, viewableRowIds } from "./relations";
import type { CurrentUser } from "./session";
import { recompute } from "./table-engine";

const { pages, rowLinks, objectLinks, users } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

export const OBJECT_PAGE = 30;
export type ObjectHit = { kind: ObjectKind; id: string; title: string; iconEmoji: string | null; iconUrl: string | null; hint: string | null };
type Row = { kind: ObjectKind; id: string; title: string; icon: string | null; icon_url: string | null; hint: string | null; at: string | null };

/**
 * One search over every kind a relation may link (title contains `query`), recent first, 30 at a time (`cursor` is the
 * offset `next` returned), leaving out what `exclude` (the cell being edited) already links. Pages are shown only if
 * the person can open them (pageLevels with all ancestors, as the sidebar), teamspaces only if they are in them.
 */
export async function searchObjects(
  user: CurrentUser,
  kinds: ObjectKind[],
  query: string,
  cursor = 0,
  exclude?: { rowId: string; propId: string },
): Promise<{ items: ObjectHit[]; next: number | null }> {
  // 7.6: a client never lists people or teamspaces.
  const allowed: readonly ObjectKind[] = isClient(user) ? OBJECT_KINDS.filter((k) => k !== "person" && k !== "teamspace") : OBJECT_KINDS;
  const want = (kinds.length ? kinds : [...OBJECT_KINDS]).filter((k) => allowed.includes(k));
  if (!want.length) return { items: [], next: null };
  const q = query.trim();
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const ts = await myTeamspaceIds(user);
  const fromPages = want.some((k) => k !== "teamspace" && k !== "person");
  const parts = [] as ReturnType<typeof sql>[];
  if (fromPages)
    parts.push(sql`
      select (case when d.id is not null then 'row' when p.kind = 'database' then 'table' else p.kind end) as kind, p.id::text as id, p.title, p.icon_emoji as icon, null as icon_url, d.title as hint,
        coalesce(p.last_edited_at, p.created_at) as at
      from pages p left join pages d on d.id = p.parent_id and d.kind = 'database'
      where p.workspace_id = ${user.workspaceId} and p.deleted_at is null and p.kind in ('page', 'database', 'dashboard', 'meeting')
        and not (p.kind = 'database' and coalesce(p.props->>'inline', '') = 'true')
        and (${q === ""} or p.title ilike ${pattern})
        ${exclude ? sql`and p.id <> ${exclude.rowId} and not exists (select 1 from row_links l where l.prop_id = ${exclude.propId} and l.from_row_id = ${exclude.rowId} and l.to_row_id = p.id)` : sql``}`);
  if (want.includes("teamspace") && ts.length)
    parts.push(sql`
      select 'teamspace' as kind, t.id::text as id, t.name as title, t.icon_emoji as icon, t.icon_url as icon_url, null as hint, t.created_at as at
      from teamspaces t where t.workspace_id = ${user.workspaceId} and t.id in (${sql.join(ts.map((i) => sql`${i}::uuid`), sql`, `)}) and (${q === ""} or t.name ilike ${pattern})
        ${exclude ? sql`and not exists (select 1 from object_links o where o.prop_id = ${exclude.propId} and o.from_row_id = ${exclude.rowId} and o.teamspace_id = t.id)` : sql``}`);
  if (want.includes("person"))
    parts.push(sql`
      select 'person' as kind, u.id::text as id, u.name as title, null as icon, null as icon_url, ${user.role === "guest" ? sql`null` : sql`u.email`} as hint, u.created_at as at
      from users u where u.workspace_id = ${user.workspaceId} and u.active and (${q === ""} or u.name ilike ${pattern} ${user.role === "guest" ? sql`` : sql`or u.email ilike ${pattern}`})
        ${exclude ? sql`and not exists (select 1 from object_links o where o.prop_id = ${exclude.propId} and o.from_row_id = ${exclude.rowId} and o.user_id = u.id)` : sql``}`);
  if (!parts.length) return { items: [], next: null };
  const raw = [
    ...(await db.execute<Row>(sql`
      select * from (${sql.join(parts, sql` union all `)}) u
      where u.kind = any(${sql.raw(`array[${want.map((k) => `'${k}'`).join(",")}]::text[]`)})
      order by u.at desc nulls last, u.id limit ${OBJECT_PAGE} offset ${Math.max(0, Math.floor(cursor))}`)),
  ];
  const pageHits = raw.filter((r) => r.kind !== "teamspace" && r.kind !== "person");
  const ok = await viewableRowIds(user, pageHits.map((r) => ({ id: r.id, parentId: null, accessRestricted: false })));
  return {
    items: raw.filter((r) => r.kind === "teamspace" || r.kind === "person" || ok.has(r.id)).map((r) => ({ kind: r.kind, id: r.id, title: r.title, iconEmoji: r.icon, iconUrl: r.icon_url, hint: r.hint })),
    next: raw.length === OBJECT_PAGE ? cursor + OBJECT_PAGE : null,
  };
}

/**
 * Replaces the objects linked from `(row.id, prop.id)`. `items` are {kind, id}; each must be of a kind the field allows,
 * live, and openable by `user`. Links to pages in Trash aren't in what a client sends back, so they stay. Recomputes the row.
 */
export async function setObjectLinks(tx: Tx, user: CurrentUser, row: { id: string; parentId: string }, prop: Prop, items: { kind: ObjectKind; id: string }[]) {
  const allowed = parseKinds(prop.config?.links?.kinds);
  if (!allowed.length) throw new AppError("VALIDATION", "Choose what this relation can link first.");
  const wanted = [...new Map(items.map((i) => [i.id, i])).values()];
  if (wanted.length > LINK_CAP) throw new AppError("LIMIT", `A cell can link at most ${LINK_CAP} objects.`);
  if (wanted.some((i) => i.id === row.id)) throw new AppError("VALIDATION", "A row can't link to itself.");

  const [pageLinks, objLinks] = await Promise.all([
    tx.select({ id: rowLinks.toRowId, position: rowLinks.position, trashed: sql<boolean>`(select p.deleted_at is not null from pages p where p.id = ${rowLinks.toRowId})` }).from(rowLinks).where(and(eq(rowLinks.propId, prop.id), eq(rowLinks.fromRowId, row.id))),
    tx.select({ id: objectLinks.id, teamspaceId: objectLinks.teamspaceId, userId: objectLinks.userId, position: objectLinks.position }).from(objectLinks).where(and(eq(objectLinks.propId, prop.id), eq(objectLinks.fromRowId, row.id))),
  ]);
  const have = new Set([...pageLinks.map((l) => l.id), ...objLinks.map((o) => (o.teamspaceId ?? o.userId)!)]);
  const keep = new Set(wanted.map((i) => i.id));
  const add = wanted.filter((i) => !have.has(i.id));

  // Validate what is new (links of a kind the field no longer allows stay until removed).
  if (add.some((i) => !allowed.includes(i.kind))) throw new AppError("VALIDATION", "This relation can't link that kind of object.");
  const addPages = add.filter((i) => i.kind !== "teamspace" && i.kind !== "person");
  if (addPages.length) {
    const found = await tx
      .select({ id: pages.id, kind: pages.kind, parentId: pages.parentId, accessRestricted: pages.accessRestricted, parentKind: sql<string | null>`(select d.kind from pages d where d.id = pages.parent_id)` })
      .from(pages)
      .where(and(inArray(pages.id, addPages.map((i) => i.id)), eq(pages.workspaceId, user.workspaceId), sql`${pages.deletedAt} is null`));
    const byId = new Map(found.map((f) => [f.id, f]));
    const seen = await viewableRowIds(user, found);
    for (const i of addPages) {
      const f = byId.get(i.id);
      if (!f || pageObjectKind(f.kind, f.parentKind === "database") !== i.kind) throw new AppError("VALIDATION", "One of those isn't a live object of the kind you picked.");
      if (!seen.has(i.id)) throw new AppError("FORBIDDEN", "You don't have access to link one of those.");
    }
  }
  const addTs = add.filter((i) => i.kind === "teamspace");
  if (addTs.length) {
    const mine = new Set(await myTeamspaceIds(user));
    if (addTs.some((i) => !mine.has(i.id))) throw new AppError("FORBIDDEN", "You can only link teamspaces you are in.");
  }
  const addUsers = add.filter((i) => i.kind === "person");
  if (addUsers.length) {
    const ok = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, addUsers.map((i) => i.id)), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
    if (ok.length !== addUsers.length) throw new AppError("VALIDATION", "That person isn't in this workspace.");
  }

  const dropPages = pageLinks.filter((l) => !keep.has(l.id) && !l.trashed).map((l) => l.id);
  const dropObjs = objLinks.filter((o) => !keep.has((o.teamspaceId ?? o.userId)!)).map((o) => o.id);
  if (dropPages.length) await tx.delete(rowLinks).where(and(eq(rowLinks.propId, prop.id), eq(rowLinks.fromRowId, row.id), inArray(rowLinks.toRowId, dropPages)));
  if (dropObjs.length) await tx.delete(objectLinks).where(inArray(objectLinks.id, dropObjs));
  if (add.length) {
    const last = [...pageLinks.map((l) => l.position), ...objLinks.map((o) => o.position)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).at(-1) ?? null;
    const keys = generateNKeysBetween(last, null, add.length);
    const at = (i: { id: string }) => keys[add.indexOf(add.find((a) => a.id === i.id)!)];
    if (addPages.length) await tx.insert(rowLinks).values(addPages.map((i) => ({ propId: prop.id, fromRowId: row.id, toRowId: i.id, position: at(i), createdBy: user.id }))).onConflictDoNothing();
    const objRows = add.filter((i) => i.kind === "teamspace" || i.kind === "person").map((i) => ({ propId: prop.id, fromRowId: row.id, ...(i.kind === "teamspace" ? { teamspaceId: i.id } : { userId: i.id }), position: at(i), createdBy: user.id }));
    if (objRows.length) await tx.insert(objectLinks).values(objRows).onConflictDoNothing();
  }
  if (add.length || dropPages.length || dropObjs.length) await tx.update(pages).set({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() }).where(eq(pages.id, row.id));
  return recompute(tx, { id: row.parentId, workspaceId: user.workspaceId }, [row.id], [prop.id]);
}

/** Kinds of objects known only by id (the views' write path sends ids): a page's kind, a teamspace, or a person. Unknown ids are left out. */
export async function kindsOf(tx: Tx, user: CurrentUser, ids: string[]): Promise<{ kind: ObjectKind; id: string }[]> {
  if (!ids.length) return [];
  const [ps, ts, us] = await Promise.all([
    tx.select({ id: pages.id, kind: pages.kind, parentKind: sql<string | null>`(select d.kind from pages d where d.id = pages.parent_id)` }).from(pages).where(and(inArray(pages.id, ids), eq(pages.workspaceId, user.workspaceId))),
    tx.select({ id: schema.teamspaces.id }).from(schema.teamspaces).where(and(inArray(schema.teamspaces.id, ids), eq(schema.teamspaces.workspaceId, user.workspaceId))),
    tx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.workspaceId, user.workspaceId))),
  ]);
  const out = new Map<string, ObjectKind>();
  for (const p of ps) {
    const k = pageObjectKind(p.kind, p.parentKind === "database");
    if (k) out.set(p.id, k);
  }
  for (const t of ts) out.set(t.id, "teamspace");
  for (const u of us) out.set(u.id, "person");
  return ids.flatMap((id) => (out.has(id) ? [{ kind: out.get(id)!, id }] : []));
}

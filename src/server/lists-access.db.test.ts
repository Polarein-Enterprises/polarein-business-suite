/*
 * Every list that names pages held against pageAccess, page by page and for every role: a title never reaches someone who
 * can't open the page, however deep it hangs (under a table row, a meeting, an inline table) below a restricted page.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/lists-access.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { auditLog, databaseForms, databaseProps, favorites, meetingActionItems, meetings, notifications, pageDocs, pageOrigins, pagePersonStats, pageShares, pages, shareLinks, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";
import { as, bodyState, load } from "./search/test-world";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("no list names a page its reader can't open", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const P = load<typeof import("./pages")>("pages");
  const W = load<typeof import("./workspace")>("workspace");
  const D = load<typeof import("./page-data")>("page-data");
  const R = load<typeof import("./relations")>("relations");
  const tag = `zz-lists-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  let seed = 11;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
  const pick = <T,>(list: readonly T[]) => list[rand(list.length)]!;

  const roles = ["owner", "admin", "member", "member", "member", "member", "guest", "guest"] as const;
  const people = await db.insert(users).values(roles.map((role, i) => ({ workspaceId: ws!.id, email: `u${i}-${tag}@example.com`, name: `ZZ u${i}`, role }))).returning();
  const spaces = await db.insert(teamspaces).values([0, 1].map((i) => ({ workspaceId: ws!.id, name: `ZZ ts${i} ${tag}`, createdBy: people[0]!.id }))).returning();
  await db.insert(teamspaceMembers).values(spaces.flatMap((ts) => people.flatMap((u) => (rand(4) ? [{ teamspaceId: ts.id, userId: u.id, role: pick(["owner", "member", "member", "viewer"] as const), sidebarPosition: "a0" }] : []))));
  const [group] = await db.insert(teams).values({ workspaceId: ws!.id, name: `ZZ team ${tag}` }).returning();
  await db.insert(teamMembers).values(people.flatMap((u) => (rand(2) ? [{ teamId: group!.id, userId: u.id }] : [])));

  // 150 pages: deep trees with tables (some inline), rows, pages under rows, meetings, synced blocks and restricted pages.
  const made: (typeof pages.$inferSelect)[] = [];
  const add = async (v: Partial<typeof pages.$inferInsert>, parent?: (typeof pages.$inferSelect)) => {
    const ts = parent ? parent.teamspaceId : v.teamspaceId !== undefined ? v.teamspaceId : null;
    const [page] = await db
      .insert(pages)
      .values({ workspaceId: ws!.id, position: "a0", createdBy: people[0]!.id, title: `ZZ p${made.length}`, lastEditedAt: new Date(), lastEditedBy: people[0]!.id, ...v, teamspaceId: ts, ownerId: parent ? parent.ownerId : ts ? null : (v.ownerId ?? pick(people).id), parentId: parent?.id ?? null })
      .returning();
    made.push(page!);
    return page!;
  };
  // The reported case and its cousins, always there: a restricted table or page, then something, then a sub-page.
  const top = await add({ teamspaceId: spaces[0]!.id });
  const table = await add({ kind: "database", accessRestricted: true }, top);
  const row = await add({}, table);
  const underRow = await add({ title: "ZZ salary of someone" }, row);
  await add({ title: "ZZ deeper" }, underRow);
  const closedPage = await add({ teamspaceId: spaces[0]!.id, accessRestricted: true });
  const meeting = await add({ kind: "meeting" }, closedPage);
  await add({ title: "ZZ under a meeting" }, meeting);
  const inline = await add({ kind: "database", props: { inline: true } }, closedPage);
  await add({ title: "ZZ under an inline row" }, await add({}, inline));
  await add({ kind: "database" }, underRow);
  while (made.length < 150) {
    const parent = made.length > 14 && rand(4) ? pick(made) : undefined;
    const kind = made.length % 17 === 3 ? "meeting" : made.length % 6 === 2 && parent?.kind !== "database" ? "database" : made.length % 23 === 5 && parent ? "synced" : "page";
    await add({ kind, teamspaceId: rand(4) ? pick(spaces).id : null, accessRestricted: !rand(6), deletedAt: rand(14) ? null : new Date(), props: kind === "database" && !rand(3) ? { inline: true } : {} }, parent);
  }
  for (const page of made.filter((p) => p.kind === "meeting"))
    await db.insert(meetings).values({ id: page.id, workspaceId: ws!.id, ownerUserId: pick(people).id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" });
  const shares: (typeof pageShares.$inferInsert)[] = [];
  const shared = new Set<string>();
  for (let i = 0; i < 160; i++) {
    const page = pick(made);
    const to = pick(["user", "user", "teamspace", "team", "ws"] as const);
    const who = to === "user" ? { userId: pick(people).id } : to === "teamspace" ? { teamspaceId: pick(spaces).id } : to === "team" ? { teamId: group!.id } : { workspaceWide: true };
    const key = `${page.id}:${JSON.stringify(who)}`;
    if (shared.has(key) || page.id === table.id || page.id === closedPage.id) continue;
    shared.add(key);
    shares.push({ pageId: page.id, ...who, level: pick(["view", "comment", "edit", "full"] as const), createdBy: people[0]!.id, expiresAt: rand(8) ? null : new Date(Date.now() - 60_000) });
  }
  await db.insert(pageShares).values(shares);
  await db.insert(favorites).values(people.flatMap((u) => made.map((p, i) => ({ userId: u.id, pageId: p.id, position: `a${i}` }))));
  const favourited = new Set(made.map((p) => p.id));
  await db.insert(pagePersonStats).values(people.flatMap((u) => made.map((p) => ({ userId: u.id, pageId: p.id, lastViewedAt: new Date() })) as (typeof pagePersonStats.$inferInsert)[]));
  // Every third page links to one page that everyone can open: the backlinks list must still be filtered.
  const hub = await add({ teamspaceId: spaces[0]!.id, title: "ZZ hub" });
  await db.insert(pageShares).values({ pageId: hub.id, workspaceWide: true, level: "view", createdBy: people[0]!.id });
  const linkers = made.filter((p) => !p.deletedAt && p.id !== hub.id);
  await db.insert(pageDocs).values(linkers.map((p) => ({ pageId: p.id, state: bodyState([`see /p/${hub.id}`]) as never })));

  // A table everyone opens, with two rows made today from meetings: one hidden under a restricted page, one in the open.
  const openTable = await add({ kind: "database", teamspaceId: spaces[0]!.id, title: "ZZ open table" });
  await db.insert(pageShares).values({ pageId: openTable.id, workspaceWide: true, level: "view", createdBy: people[0]!.id });
  const openMeeting = await add({ kind: "meeting", teamspaceId: spaces[0]!.id });
  await db.insert(meetings).values({ id: openMeeting.id, workspaceId: ws!.id, ownerUserId: people[0]!.id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" });
  const fromRows = [await add({ title: "ZZ from hidden meeting" }, openTable), await add({ title: "ZZ from open meeting" }, openTable)];
  const fromMeeting = [meeting, openMeeting];
  const { workspaceMeta } = load<typeof import("./meetings/core")>("meetings/core");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: (await workspaceMeta(ws!.id)).timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  await db.insert(pageOrigins).values(fromRows.map((r, i) => ({ pageId: r.id, source: "meeting" as const, sourceId: fromMeeting[i]!.id, createdOn: today })));
  // An Inbox item about every page for every person, as an earlier share or mention would have left it.
  await db.insert(notifications).values(people.flatMap((u) => made.map((p) => ({ workspaceId: ws!.id, userId: u.id, actorId: people[0]!.id, kind: "mention" as const, pageId: p.id, sourceId: `zz:${p.id}`, params: { title: p.title, target_ids: made.slice(0, 50).map((x) => x.id) }, detail: { message: "" } }))));
  // An Admin log line about every page, with the name the page had then.
  await db.insert(auditLog).values(made.map((p) => ({ workspaceId: ws!.id, actorId: people[0]!.id, actorLabel: "ZZ u0", action: "share.add", pageId: p.id, targetType: "page", targetId: p.id, targetLabel: `then ${p.title}` })));
  await load<typeof import("./search/index")>("search/index").sweepWorkspace(ws!.id, { force: true });

  const byId = new Map(made.map((p) => [p.id, p]));
  const under = (p: (typeof made)[number]) => {
    const up: string[] = [];
    for (let c = byId.get(p.parentId ?? ""); c; c = byId.get(c.parentId ?? "")) up.push(c.kind);
    return up.join("<");
  };
  const label = (id: string) => `${byId.get(id)?.title ?? id} (${byId.get(id)?.kind}, under ${byId.get(id) ? under(byId.get(id)!) : "?"})`;
  const problems: string[] = [];
  let [hidden, shown] = [0, 0];
  try {
    for (const u of people) {
      as(u);
      const can = new Map<string, boolean>();
      for (const p of made) can.set(p.id, Boolean((await P.pageAccess(u, p.id))?.level));
      const mine = new Set(await P.myTeamspaceIds(u));
      const home = (p: (typeof made)[number]) => (p.teamspaceId ? mine.has(p.teamspaceId) : p.ownerId === u.id);
      const none = (list: string, ids: string[]) => {
        const leaked = ids.filter((id) => !can.get(id));
        if (leaked.length) problems.push(`${list} shows ${u.name} (${u.role}) ${leaked.length}: ${leaked.slice(0, 3).map(label).join("; ")}`);
      };
      const exactly = (list: string, ids: string[], expected: (typeof made)) => {
        none(list, ids);
        const got = new Set(ids);
        const missing = expected.filter((p) => can.get(p.id) && !got.has(p.id));
        if (missing.length) problems.push(`${list} lacks, for ${u.name} (${u.role}), ${missing.length}: ${missing.slice(0, 3).map((p) => label(p.id)).join("; ")}`);
      };
      const rowOf = (p: (typeof made)[number]) => byId.get(p.parentId ?? "")?.kind === "database";
      const inlineTable = (p: (typeof made)[number]) => p.kind === "database" && (p.props as { inline?: boolean })?.inline === true;
      const inTree = (p: (typeof made)[number]) => !p.deletedAt && !rowOf(p) && p.kind !== "meeting" && p.kind !== "synced" && !inlineTable(p);

      const side = await P.getSidebar(u);
      exactly("sidebar", [...side.pages, ...side.shared].filter((p) => byId.has(p.id)).map((p) => p.id), made.filter((p) => inTree(p) && home(p)));
      exactly("sidebar favourites", side.favorites.map((f) => f.id), made.filter((p) => !p.deletedAt && favourited.has(p.id) && home(p)));
      const overview = await W.getWorkspaceHome(u);
      none("home recent", overview.recent.map((p) => p.id));
      none("home favourites", overview.favorites.map((p) => p.id));
      none("home My pages", overview.myPages.map((p) => p.id));
      none("recently visited", (await W.recentlyVisited(u, 100)).map((p) => p.id));
      none("sidebar Recent", (await W.recentItems(u, made.map((p) => p.id))).map((p) => p.id));
      for (const other of [people[0]!, people[2]!]) none("person profile", (await P.getPersonProfile(u, other.id))!.recent.map((p) => p.id));
      for (const t of spaces.filter((s) => mine.has(s.id))) none("teamspace overview", (await P.getTeamspaceOverview(u, t.id)).pages.map((p) => p.id));
      none("trash", (await P.listTrash(u)).map((p) => p.id));
      none("move targets", (await D.moveTargets(u)).pages.map((p) => p.id));
      if (can.get(hub.id)) none("backlinks", (await D.getBacklinks(u, hub.id)).map((p) => p.id));
      for (const p of made.filter((m) => can.get(m.id) && !m.deletedAt && m.kind !== "meeting" && m.kind !== "synced")) none(`breadcrumbs of ${p.title}`, (await P.getPage(u, p.id)).crumbs.map((c) => c.id));

      const { searchPages } = load<typeof import("./search")>("search");
      const found = await searchPages("ZZ p");
      none("quick search", found.map((h) => h.id));
      const links = load<typeof import("./object-links")>("object-links");
      let next: number | null = 0;
      const objects: string[] = [];
      while (next !== null) {
        const page: Awaited<ReturnType<typeof links.searchObjects>> = await links.searchObjects(u, ["page", "table", "row", "meeting", "dashboard"] as never, "ZZ", next);
        objects.push(...page.items.map((i) => i.id));
        next = page.next;
      }
      none("link picker", objects);
      // The tables lists of the API and the pickers rest on these two.
      none("relation tables", (await R.listViewableDatabases(u)).map((t) => t.id));
      const tables = made.filter((p) => p.kind === "database");
      // The full search (titles, the parent named under a hit, the places it says), as ⌘K shows them.
      const S = load<typeof import("./search/workspace-search")>("search/workspace-search");
      let cursor: string | null = null;
      const full: string[] = [];
      do {
        const r: Awaited<ReturnType<typeof S.searchWorkspace>> = await S.searchWorkspace(u, "ZZ", { limit: 50, cursor });
        full.push(...r.items.flatMap((i) => (i.pageId ? [i.pageId] : [])));
        cursor = r.nextCursor;
      } while (cursor);
      assert.ok(full.length > 3 || u.role === "guest", `full search found ${full.length} for ${u.name}`);
      none("full search", full);
      none("top search", (await load<typeof import("./search/quick-search")>("search/quick-search").quickSearch(u, "ZZ", { budgetMs: 60_000, top: 50 })).items.flatMap((i) => (i.pageId ? [i.pageId] : [])));
      none("search parent names", found.flatMap((h) => (h.parent ? [made.find((m) => m.title === h.parent)?.id ?? ""] : [])).filter(Boolean));
      // @ mentions and page chips.
      const E = load<typeof import("./editor-actions")>("editor-actions");
      none("mention list", (await E.getEditorDirectory()).pages.map((p) => p.id));
      none("page chips", Object.entries(await E.getPageTitles(made.slice(0, 200).map((p) => p.id))).flatMap(([id, t]) => ("closed" in t ? [] : [id])));
      // The Inbox and a folded item's targets.
      const I = load<typeof import("./inbox-actions")>("inbox-actions");
      const inbox = await I.listInbox({ limit: 500 });
      // An item on a page since trashed stays, marked "In Trash" (SN-5), for whoever could open the page.
      none("Inbox", inbox.items.flatMap((i) => (i.pageId && !byId.get(i.pageId)!.deletedAt ? [i.pageId] : [])));
      if (inbox.items[0]) none("Inbox expanded", (await I.expandInboxItem(inbox.items[0].id)).map((t) => t.id));
      // The Admin log: today's name only for a page the reader can open, the copied name otherwise.
      if (u.role === "owner" || u.role === "admin") {
        const log = (await load<typeof import("./audit")>("audit").queryAudit(u, {}, 500)).rows;
        assert.ok(log.length >= made.length);
        none("Admin log page names", log.flatMap((l) => (l.page ? [l.page.id] : [])));
        assert.ok(log.every((l) => l.targetLabel!.startsWith("then ")), "the copied name stays");
      }
      // REST and MCP, with a token that covers everything this person could.
      const { R: routes } = load<typeof import("./api/services")>("api/services");
      const scopes = [...spaces.map((s) => ({ type: "teamspace" as const, id: s.id })), ...tables.map((t) => ({ type: "table" as const, id: t.id })), { type: "table" as const, id: openTable.id }];
      const auth = { ok: true, actor: u, token: { id: crypto.randomUUID(), workspaceId: ws!.id, mode: "read", scopes } };
      const call = async (route: { run: (c: never) => Promise<{ body?: unknown }> }, query = "", params = {}) => (await route.run({ auth, query: new URLSearchParams(query), params } as never)).body as { items: { id: string; pageId?: string }[] };
      none("REST search", (await call(routes.search, "q=ZZ&limit=50")).items.flatMap((i) => (i.pageId ? [i.pageId] : [])));
      none("REST tables", (await call(routes.listTables)).items.map((i) => i.id));
      const mcp = load<typeof import("./mcp/tools")>("mcp/tools").buildMcpServer({ actor: u as never, grant: { id: crypto.randomUUID(), workspaceId: ws!.id, userId: u.id }, write: false }) as unknown as { _registeredTools: Record<string, { handler: (a: object) => Promise<{ content: { text: string }[] }> }> };
      const tool = async (name: string, args: object) => (await mcp._registeredTools[name]!.handler(args)).content[0]!.text;
      const titlesIn = (text: string) => made.filter((m) => text.includes(`"${m.title}"`)).map((m) => m.id);
      none("MCP search", titlesIn(await tool("search", { query: "ZZ", limit: 20 })));
      none("MCP tables", titlesIn(await tool("list_tables", {})));
      for (const p of made.filter((m) => can.get(m.id) && !m.deletedAt && m.kind === "page").slice(0, 12)) none(`MCP page path of ${p.title}`, titlesIn(await tool("get_page", { page_id: p.id })));
      // "New from meetings today" and "From meeting": the meeting is named only to someone who may open it.
      const V = load<typeof import("./table-view-data")>("table-view-data");
      const strip = (await V.tableViewData(u, openTable.id, {})).meetingStrip;
      assert.equal(strip.length, 2, "both rows stay listed");
      for (const [i, row] of fromRows.entries()) {
        const may = can.get(fromMeeting[i]!.id)!;
        assert.equal(strip.find((s) => s.id === row.id)!.meetingTitle, may ? fromMeeting[i]!.title : null, `meeting strip for ${u.name} (${u.role}), meeting ${i}`);
        const badge = await V.rowOriginFor(u, row.id);
        assert.equal(badge?.title ?? null, may ? fromMeeting[i]!.title : null, `From meeting badge for ${u.name} (${u.role}), meeting ${i}`);
        hidden += may ? 0 : 1;
        shown += may ? 1 : 0;
      }
      exactly("API tables", [...(await R.viewableRowIds(u, tables.filter((t) => !t.deletedAt)))], tables.filter((t) => !t.deletedAt));
      const C = load<typeof import("./component-actions")>("component-actions");
      const sources = await C.listComponentSources();
      assert.ok(sources.ok);
      none("component sources", sources.data.tables.map((t) => t.id));
      none("component sources' page names", sources.data.tables.filter((t) => t.parentId && byId.get(t.parentId)?.title === t.where).map((t) => t.parentId!));
      const linked = await load<typeof import("./linked-view-actions")>("linked-view-actions").listTablesForLinkedView();
      assert.ok(linked.ok);
      none("linked view tables", linked.data.map((t) => t.id));
      as(u);
      none("editable tables", (await load<typeof import("./meeting-settings-actions")>("meeting-settings-actions").listEditableTables()).map((t) => t.id));
      const synced = await load<typeof import("./synced-actions")>("synced-actions").listSyncedBlocks("");
      if (synced.ok) none("synced blocks", synced.data.map((s) => s.id));
      const shareState = load<typeof import("./share-actions")>("share-actions");
      for (const p of made.filter((m) => can.get(m.id) && !m.deletedAt && m.parentId && m.kind === "page").slice(0, 25)) {
        const st = await shareState.getShareState(p.id);
        if (!st.ok) continue;
        const named: string[] = JSON.stringify(st.data).match(/ZZ p\d+|ZZ salary of someone|ZZ deeper|ZZ under[a-z ]*/g) ?? [];
        none(`share dialog of ${p.title}`, made.filter((m) => m.id !== p.id && named.includes(m.title)).map((m) => m.id));
      }
    }
    assert.deepEqual(problems.slice(0, 60), [], `${problems.length} problems`);
    assert.ok(hidden > 0 && shown > 0, `meeting names: ${hidden} hidden, ${shown} shown`);
  } finally {
    const ids = made.map((p) => p.id);
    await load<typeof import("./test-support/purge-audit")>("test-support/purge-audit").purgeAuditLog(db, [ws!.id]).catch(() => undefined);
    await db.execute(sql`delete from favorites where page_id = any(${sql.param(ids)}::uuid[])`).catch(() => undefined);
    await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(pages).where(eq(pages.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(users).where(eq(users.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(workspaces).where(eq(workspaces.id, ws!.id)).catch(() => undefined);
  }
});

/*
 * Round 30: names that left through something else than a list. One restricted page holds a table with a row and a
 * meeting; a member who can't open it, and an anonymous visitor, must not read those names anywhere.
 */
test("a closed page's name stays out of public pages, chips and what another page shows of it", { skip: !process.env.DATABASE_URL, timeout: 300_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const tag = `zz-names-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const [owner, member] = await db.insert(users).values((["owner", "member"] as const).map((role) => ({ workspaceId: ws!.id, email: `${role}-${tag}@example.com`, name: `ZZ ${role}`, role }))).returning();
    const [priv] = await db.insert(teamspaces).values({ workspaceId: ws!.id, name: "ZZSECRET teamspace", visibility: "private", createdBy: owner!.id }).returning();
    const [open] = await db.insert(teamspaces).values({ workspaceId: ws!.id, name: "ZZ open teamspace", createdBy: owner!.id }).returning();
    await db.insert(teamspaceMembers).values([{ teamspaceId: priv!.id, userId: owner!.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: open!.id, userId: owner!.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: open!.id, userId: member!.id, role: "member", sidebarPosition: "a1" }]);
    const add = async (title: string, v: Partial<typeof pages.$inferInsert> = {}) =>
      (await db.insert(pages).values({ workspaceId: ws!.id, teamspaceId: open!.id, position: "a0", createdBy: owner!.id, title, ...v }).returning())[0]!;
    const closed = await add("ZZSECRET page", { accessRestricted: true });
    const table = await add("ZZSECRET table", { kind: "database", parentId: closed.id });
    const row = await add("ZZSECRET row", { parentId: table.id });
    const meeting = await add("ZZSECRET meeting", { kind: "meeting", parentId: closed.id });
    await db.insert(meetings).values({ id: meeting.id, workspaceId: ws!.id, ownerUserId: owner!.id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" });
    const seen = await add("ZZ open page");

    // R30-1: a public page that mentions them, in every way a body can.
    const Y = req("yjs") as typeof import("yjs");
    const doc = new Y.Doc();
    const group = new Y.XmlElement("blockGroup");
    doc.getXmlFragment("document-store").insert(0, [group]);
    const node = (name: string, attrs: Record<string, string>, kids: InstanceType<typeof Y.XmlElement>[] = []) => {
      const el = new Y.XmlElement(name);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      el.insert(0, kids as never);
      return el;
    };
    const block = (content: InstanceType<typeof Y.XmlElement>) => node("blockContainer", { id: crypto.randomUUID() }, [content]);
    group.insert(0, ([
      ...[closed, table, row, meeting, seen].map((p) => block(node("paragraph", {}, [node("mention", { kind: "page", id: p.id, label: p.title })]))),
      block(node("linkToPage", { pageId: row.id, title: row.title })),
      block(node("meetingLink", { meetingId: meeting.id, title: meeting.title, heldAt: "" })),
      block(node("paragraph", {}, [node("linkMention", { url: `http://localhost:3100/p/${table.id}`, title: table.title, icon: "" })])),
    ]) as never);
    const shown = await add("ZZ public page");
    await db.insert(pageDocs).values({ pageId: shown.id, state: Buffer.from(Y.encodeStateAsUpdate(doc)) as never });
    const token = `zz${crypto.randomUUID().replaceAll("-", "")}`;
    await db.insert(shareLinks).values([{ token, pageId: shown.id, level: "view", createdBy: owner!.id }, { token: `${token}b`, pageId: seen.id, level: "view", createdBy: owner!.id }]);
    const PS = load<typeof import("./public-share")>("public-share");
    const publicHtml = JSON.stringify((await PS.loadPublicPage(token))!.blocks);
    assert.ok(!publicHtml.includes("ZZSECRET"), `public page: ${publicHtml}`);
    assert.match((await PS.loadPublicPage(token))!.blocks.find((b) => b.type === "linkToPage")!.html, /<p[^>]*>Not shared with you<\/p>/, "the blanked link-to-page block says so");
    assert.ok(publicHtml.includes("Not shared with you") && publicHtml.includes("ZZ open page") && publicHtml.includes(`/s/${token}b`), "a page with its own link keeps its name and opens");

    // ...and a public form of the closed table doesn't name the table.
    await db.insert(databaseProps).values({ id: crypto.randomUUID(), databasePageId: table.id, name: "Name", type: "title", position: "a0" });
    const formToken = `zz${crypto.randomUUID().replaceAll("-", "")}`;
    await db.insert(databaseForms).values({ databasePageId: table.id, token: formToken, name: "ZZ form", title: "ZZ form", access: "public", status: "open", createdBy: owner!.id });
    const form = await load<typeof import("./form-actions")>("form-actions").loadPublicForm(formToken);
    assert.equal(form.state, "open");
    assert.ok(!JSON.stringify(form).includes("ZZSECRET"), "public form");

    // R30-2: what a page chip is told.
    as(member!);
    const chips = await load<typeof import("./editor-actions")>("editor-actions").getPageTitles([closed.id, table.id, row.id, meeting.id, seen.id, crypto.randomUUID()]);
    assert.ok(!JSON.stringify(chips).includes("ZZSECRET"), "chips");
    assert.equal(Object.values(chips).filter((c) => "closed" in c).length, 5);
    assert.equal((chips[seen.id] as { title: string }).title, "ZZ open page");
    as(owner!);
    assert.equal(((await load<typeof import("./editor-actions")>("editor-actions").getPageTitles([row.id]))[row.id] as { title: string }).title, "ZZSECRET row");

    // R30-3: the Action items of a meeting everyone may read name a task row only to those who can open it.
    const talk = await add("ZZ open meeting", { kind: "meeting" });
    await db.insert(meetings).values({ id: talk.id, workspaceId: ws!.id, ownerUserId: owner!.id, mode: "online", language: "en", heldAt: new Date(), status: "ready" });
    await db.insert(pageShares).values({ pageId: talk.id, userId: member!.id, level: "view", createdBy: owner!.id });
    await db.insert(meetingActionItems).values({ meetingId: talk.id, source: "person", text: "ZZ do it", position: "a0", status: "sent", taskRowId: row.id });
    const summary = load<typeof import("./meetings/summary")>("meetings/summary");
    const items = await summary.listActionItems(member! as never, talk.id);
    assert.ok(items.length === 1 && !JSON.stringify(items).includes("ZZSECRET") && !JSON.stringify(items).includes(row.id), "action items");
    assert.equal(items[0]!.taskClosed, true);
    assert.equal((await summary.listActionItems(owner! as never, talk.id))[0]!.taskTitle, "ZZSECRET row");

    // R30-4: a task table under a restricted page is neither named nor offered.
    await db.update(pages).set({ title: "ZZSECRET Tasks" }).where(eq(pages.id, table.id));
    const T = load<typeof import("./meetings/tasks")>("meetings/tasks");
    assert.equal(await T.taskTableOf(open!.id, member! as never), null);
    assert.equal((await T.taskTableOf(open!.id, owner! as never))?.tableId, table.id);
    const [admin] = await db.insert(users).values({ workspaceId: ws!.id, email: `admin-${tag}@example.com`, name: "ZZ admin", role: "admin" }).returning();
    assert.ok(!JSON.stringify(await T.listTeamspaceTables(admin! as never, open!.id)).includes("ZZSECRET"), "table choice");
    await assert.rejects(() => T.setTaskTable(admin! as never, open!.id, table.id));

    // R30-5: the teamspace's progress table keeps its number, not its name or modules.
    const tp = load<typeof import("./teamspace-progress")>("teamspace-progress");
    const statusProp = crypto.randomUUID();
    await db.insert(databaseProps).values({ id: statusProp, databasePageId: table.id, name: "Status", type: "status", position: "a1", options: [{ id: "d", name: "Done", color: "green", group: "complete" }] });
    const sync = await tp.progressFor(member!, table.id);
    assert.ok(!JSON.stringify(sync).includes("ZZSECRET") && !JSON.stringify(sync).includes(table.id), `progress: ${JSON.stringify(sync)}`);
    assert.equal((await tp.progressFor(owner!, table.id)).table?.id, table.id);

    // R30-6: a row shared on its own doesn't name the table it sits in.
    await db.insert(pageShares).values({ pageId: row.id, userId: member!.id, level: "view", createdBy: owner!.id });
    const D = load<typeof import("./databases")>("databases");
    const context = await D.getRowContext(member!, { id: row.id, parentId: table.id, props: {} });
    assert.equal(context!.database.title, "");
    assert.equal(context!.database.closed, true);
    assert.equal((await D.getRowContext(owner!, { id: row.id, parentId: table.id, props: {} }))!.database.closed, false);

    // R30-7: a page shared out of a private teamspace doesn't name it, in the breadcrumb or the share dialog.
    const lent = await add("ZZ lent page", { teamspaceId: priv!.id });
    await db.insert(pageShares).values({ pageId: lent.id, userId: member!.id, level: "full", createdBy: owner!.id });
    as(member!);
    const opened = await load<typeof import("./pages")>("pages").getPage(member!, lent.id);
    assert.equal(opened.home.name, "");
    const dialog = await load<typeof import("./share-actions")>("share-actions").getShareState(lent.id);
    assert.ok(dialog.ok && !JSON.stringify(dialog.data).includes("ZZSECRET teamspace"), "share dialog");
    assert.equal((await load<typeof import("./pages")>("pages").getPage(owner!, lent.id)).home.name, "ZZSECRET teamspace");

    // R30-8: a chain of formulas names nothing of a table the person can't open.
    const E = load<typeof import("./table-engine")>("table-engine");
    const prop = (id: string, name: string) => ({ id, name, type: "formula" }) as never;
    const said = E.crossCycleMessage(new Map([["home", [prop("a", "Mine")]], ["far", [prop("b", "ZZSECRET column")]]]) as never, ["home/a", "far/b", "home/a"], new Map([["far", "ZZSECRET table"]]), "home", prop("a", "Mine"), new Set(["far"]));
    assert.ok(!said.includes("ZZSECRET") && said.includes("another table"), said);
  } finally {
    await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(pages).where(eq(pages.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(users).where(eq(users.workspaceId, ws!.id)).catch(() => undefined);
    await db.delete(workspaces).where(eq(workspaces.id, ws!.id)).catch(() => undefined);
    await (globalThis as { pbsBlocknote?: { worker: { terminate: () => Promise<number> } } }).pbsBlocknote?.worker.terminate();
  }
});

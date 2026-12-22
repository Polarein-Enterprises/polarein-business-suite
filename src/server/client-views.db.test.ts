/*
 * 7.6 phase 9: client table views (AC-10, AC-23, AC-7 approve). Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-views.db.test.ts. Own workspaces "ZZ cv A/B", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, clientCompanies, databaseProps, databaseViews, pages, rowLinks, teamMembers, teams, teamspaceMembers, teamspaces, users, viewShares, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => null, getSignedInUser: async () => null });

const rejects = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message));

test("a client sees only the scoped rows and fields; export and approve follow the scope", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const V = load<typeof import("./client-views")>("client-views");
  const [A] = await db.insert(workspaces).values({ name: "ZZ cv A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ cv B" }).returning();
  try {
    const tag = Date.now();
    const person = (ws: string, name: string, role: "owner" | "member" | "guest" = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const owner = await person(A.id, "owner", "owner");
    const member = await person(A.id, "member");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ cv ${tag}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values([{ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: ts.id, userId: member.id, role: "member", sidebarPosition: "a0" }]);
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: A.id, ownerId: null, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);

    // Clients table with two companies' rows; the projects table links to them.
    const clientsTable = await mk({ kind: "database", title: "ZZ Clients" });
    const [rowA, rowB] = [await mk({ parentId: clientsTable.id, title: "Acme" }), await mk({ parentId: clientsTable.id, title: "Bolt" })];
    const [coA] = await db.insert(clientCompanies).values({ workspaceId: A.id, name: "Acme", rowId: rowA.id, createdBy: owner.id }).returning();
    const [coB] = await db.insert(clientCompanies).values({ workspaceId: A.id, name: "Bolt", rowId: rowB.id, createdBy: owner.id }).returning();
    const [coC] = await db.insert(clientCompanies).values({ workspaceId: A.id, name: "NoRow", createdBy: owner.id }).returning();
    const a1 = await person(A.id, "a1", "guest", { clientCompanyId: coA.id });
    const a2 = await person(A.id, "a2", "guest", { clientCompanyId: coA.id });
    const b1 = await person(A.id, "b1", "guest", { clientCompanyId: coB.id });
    const c1 = await person(A.id, "c1", "guest", { clientCompanyId: coC.id });
    const plain = await person(A.id, "plain", "guest"); // a freelancer, not a client
    const outsider = await person(B.id, "outsider", "guest");

    const table = await mk({ kind: "database", title: "ZZ Projects" });
    let n = 0;
    const prop = async (name: string, type: string, extra: Record<string, unknown> = {}) =>
      db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, position: `a${++n}`, ...extra }).returning().then((r) => r[0]);
    const opts = [{ id: "open", name: "Open", color: "blue" }, { id: "closed", name: "Closed", color: "gray" }];
    const title = await prop("Name", "title");
    const status = await prop("Status", "status", { options: opts });
    const secret = await prop("Secret", "text");
    const note = await prop("Note", "text");
    const rel = await prop("Client", "relation", { config: { relation: { databaseId: clientsTable.id } } });
    const form = await prop("Calc", "formula", { config: { formula: { text: "1" } } });
    const approval = await prop("Approval", "approval", { options: [{ id: "pending", name: "Pending", color: "gray" }, { id: "approved", name: "Approved", color: "green" }, { id: "rejected", name: "Rejected", color: "red" }, { id: "changes", name: "Changes requested", color: "amber" }] });
    const row = (t: string, st: string, extra: Record<string, unknown> = {}) => mk({ parentId: table.id, title: t, props: { [status.id]: st, [secret.id]: `secret ${t}`, [note.id]: `note ${t}`, ...extra } });
    const [r1, r2, r3, r4, r5] = [await row("P1", "open"), await row("P2", "open"), await row("P3", "closed"), await row("P4", "open"), await row("P5", "open", { [approval.id]: { state: "rejected", by: owner.id, at: new Date().toISOString() } })];
    for (const [r, to] of [[r1, rowA], [r2, rowA], [r3, rowA], [r4, rowB], [r5, rowA]] as const) await db.insert(rowLinks).values({ propId: rel.id, fromRowId: r.id, toRowId: to.id, position: "a0", createdBy: owner.id });
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Shared", spec: { type: "table", filter: { op: "and", children: [] }, sorts: [{ propId: title.id, dir: "asc" }] }, position: "a0", createdBy: owner.id }).returning();
    const empty = { op: "and" as const, children: [] };
    const scope = { extraFilter: { op: "and" as const, children: [{ propId: status.id, op: "is" as const, value: "open" }] }, fieldIds: [title.id, status.id, note.id, approval.id], companyMode: true, allowRowPeek: true, allowExport: true, allowApproveProp: approval.id };
    const share = await V.shareViewWithClient(owner, view.id, { userId: a1.id }, scope);
    const teamClients = (await db.insert(teams).values({ workspaceId: A.id, name: "ZZ clients", kind: "clients" }).returning())[0];
    await db.insert(teamMembers).values({ teamId: teamClients.id, userId: a2.id });
    const teamShare = await V.shareViewWithClient(owner, view.id, { teamId: teamClients.id }, { ...scope, companyMode: false, allowExport: false, allowApproveProp: null, allowRowPeek: false });

    // Rows: view filter AND extra filter AND own company. a1 (Acme) sees P1, P2, P5 (not closed P3, not Bolt's P4); only shown fields.
    const read = await V.readClientView(a1, share);
    assert.deepEqual(read.rows.map((r) => r.id).sort(), [r1.id, r2.id, r5.id].sort());
    assert.equal(read.total, 3);
    assert.deepEqual(read.fields.map((f) => f.name), ["Name", "Status", "Note", "Approval"]);
    assert.ok(read.rows.every((r) => !(secret.id in r.cells) && !(rel.id in r.cells) && !(form.id in r.cells)));
    assert.ok(!JSON.stringify(read).includes("secret "), "hidden field values never leave the server");
    assert.deepEqual(read.rows.find((r) => r.id === r5.id)!.cells[approval.id], { state: "rejected" }, "approval shows state only");
    // Group share without company mode: a2 sees every open row, Bolt's too, still no secret.
    assert.equal((await V.readClientView(a2, teamShare)).total, 4);
    // Totals count scoped rows only: a1's total is 3 although the table has 5.
    // Two companies: b1 has no share; the same share id is nothing for them, for a plain guest, a member, another workspace.
    for (const who of [b1, plain, member, owner, outsider, c1]) await rejects(V.readClientView(who, share), /isn't shared with you/);
    await rejects(V.readClientView(a2, share), /isn't shared with you/); // a2 only has the group share
    // Company mode with a company that has no row shows nothing (fails closed).
    const shareC = await V.shareViewWithClient(owner, view.id, { userId: c1.id }, scope);
    assert.equal((await V.readClientView(c1, shareC)).total, 0);
    const shareB = await V.shareViewWithClient(owner, view.id, { userId: b1.id }, scope);
    assert.deepEqual((await V.readClientView(b1, shareB)).rows.map((r) => r.id), [r4.id], "another company sees only its own rows");

    // Row peek: in scope yes, outside scope / other company / hidden by filter: not found. Peek off: refused.
    assert.equal((await V.peekClientRow(a1, share, r1.id)).id, r1.id);
    for (const id of [r3.id, r4.id, rowA.id, clientsTable.id]) await rejects(V.peekClientRow(a1, share, id), /isn't in this view/);
    await rejects(V.peekClientRow(a2, teamShare, r1.id), /isn't turned on/);

    // Export: only with the flag, shown fields only, formula-safe.
    await db.update(pages).set({ props: sql`${pages.props} || ${JSON.stringify({ [note.id]: "=HYPERLINK(1)" })}::jsonb` }).where(eq(pages.id, r1.id));
    const csv = await V.exportClientView(a1, share);
    assert.match(csv, /Name,Status,Note,Approval/);
    assert.match(csv, /'=HYPERLINK/);
    assert.ok(!csv.includes("secret ") && !csv.includes("P3") && !csv.includes("P4"));
    await rejects(V.exportClientView(a2, teamShare), /isn't turned on/);

    // Approve: writes only the approval cell, logs it, refuses outside the scope, a rejected row, the same state twice, and a closed scope.
    const before = (await db.select().from(pages).where(eq(pages.id, r1.id)))[0].props as Record<string, unknown>;
    assert.deepEqual(await V.approveClientRow(a1, share, r1.id, "approve", "ok"), { state: "approved" });
    const after1 = (await db.select().from(pages).where(eq(pages.id, r1.id)))[0].props as Record<string, { state: string; by: string }>;
    assert.deepEqual({ ...after1, [approval.id]: undefined }, { ...before, [approval.id]: undefined }, "nothing else changed");
    assert.equal(after1[approval.id].state, "approved");
    assert.equal(after1[approval.id].by, a1.id);
    await rejects(V.approveClientRow(a1, share, r1.id, "approve"), /can't be moved/);
    assert.deepEqual(await V.approveClientRow(a1, share, r1.id, "send_back", "redo"), { state: "changes" });
    await rejects(V.approveClientRow(a1, share, r5.id, "approve"), /can't be moved/);
    await rejects(V.approveClientRow(a1, share, r4.id, "approve"), /isn't in this view/);
    await rejects(V.approveClientRow(a2, teamShare, r1.id, "approve"), /isn't turned on/);
    const lines = await db.select().from(auditLog).where(eq(auditLog.workspaceId, A.id));
    assert.deepEqual(lines.filter((l) => l.action.startsWith("client.")).map((l) => l.action).sort(), ["client.approved", "client.exported", "client.sent_back"]);

    // The scope can't be set to leak: hidden types, unknown fields, loose filters, a non-client, a non-Full member.
    for (const bad of [{ ...scope, fieldIds: [title.id, rel.id] }, { ...scope, fieldIds: [title.id, form.id] }, { ...scope, fieldIds: [title.id, "00000000-0000-4000-8000-000000000000"] }, { ...scope, fieldIds: [] }, { ...scope, allowApproveProp: status.id }, { ...scope, extraFilter: { op: "and" as const, children: [{ propId: status.id, op: "is" as const }] } }, { ...scope, extraFilter: { op: "and" as const, children: [{ propId: rel.id, op: "is_not" as const, value: "x" }] } }])
      await assert.rejects(V.updateClientViewScope(owner, share, bad as never));
    // Aman 22 Dec: guest = client: a guest without a company is a client too, so a view may be shared with them (was refused).
    await rejects(V.shareViewWithClient(owner, view.id, { userId: outsider.id }, scope), /only be shared with clients/);
    await rejects(V.shareViewWithClient(member, view.id, { userId: a1.id }, { ...scope, extraFilter: empty }), /Full access|edit|view/i);
    await rejects(V.shareViewWithClient(a1, view.id, { userId: a2.id }, scope), /Clients can't share/);
    await rejects(V.listClientViewShares(a1, view.id), /Clients can't share/);

    // A broken extra filter (a deleted column) shows nothing instead of everything.
    await db.update((await import("./db/schema")).clientViewScopes).set({ extraFilter: { op: "and", children: [{ propId: "00000000-0000-4000-8000-000000000000", op: "is", value: "x" }] } }).where(eq((await import("./db/schema")).clientViewScopes.viewShareId, share));
    assert.equal((await V.readClientView(a1, share)).total, 0);

    // An expired share gives nothing; removing it too; a trashed table too.
    await db.update(viewShares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(viewShares.id, teamShare));
    await rejects(V.readClientView(a2, teamShare), /isn't shared with you/);
    await V.removeClientViewShare(owner, shareB);
    await rejects(V.readClientView(b1, shareB), /isn't shared with you/);
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, table.id));
    await rejects(V.readClientView(a1, share), /isn't shared with you/);
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, table.id));

    // A member's own view of the same table is unchanged by any of this: runView still sees every row and every column.
    const { runView } = load<typeof import("./views")>("views");
    const { readViewSpec } = await import("@/lib/views/spec");
    const props = await load<typeof import("./databases")>("databases").getProps(table.id);
    const all = await runView(member, table.id, readViewSpec({}, props), {}, { props: props as never, people: [] });
    assert.equal(all.total, 5);
  } finally {
    const ws = [A.id, B.id];
    const teamIds = (await db.select({ id: teams.id }).from(teams).where(inArray(teams.workspaceId, ws))).map((r) => r.id);
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, ws))).map((r) => r.id);
    await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, ws));
    await db.delete(pages).where(inArray(pages.workspaceId, ws));
    if (teamIds.length) await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds));
    if (teamIds.length) await db.delete(teams).where(inArray(teams.id, teamIds));
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ws));
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.update(users).set({ clientCompanyId: null }).where(inArray(users.workspaceId, ws));
      await tx.delete(clientCompanies).where(inArray(clientCompanies.workspaceId, ws));
      await tx.delete(auditLog).where(inArray(auditLog.workspaceId, ws));
      await tx.delete(users).where(inArray(users.workspaceId, ws));
      await tx.delete(workspaces).where(inArray(workspaces.id, ws));
    });
  }
});

/*
 * Builds the "Polarein Internal" teamspace: the Notion export (.notion-export/internal and hq) as real PBS tables
 * (typed columns, rows as pages with their bodies, relations re-linked) plus the organisation templates a company
 * needs (handbook, policies, onboarding, OKRs, meetings, leave, IT, tools, vendors, brand, wiki, budget).
 *
 *   pnpm build:internal [--reset] [--export=.notion-export]
 *
 * Re-runnable: without --reset an existing build is left alone. --reset deletes only this teamspace's pages and
 * builds them again (the teamspace, its members and their sidebar places stay). A "Polarein Internal" teamspace
 * that this script didn't build (an older import) is renamed "Polarein Internal (old import)", never deleted.
 * Nothing else in the workspace is read or written apart from the users table (members and person cells).
 * Left out on purpose: the "vdsgsd" test page, and Job Applications / Website Enquiries (people's personal details).
 */
import { BlockNoteSchema, createBlockSpec, defaultBlockSpecs } from "@blocknote/core";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { notionToMarkdown, parseCsv, parseExportFile, type ExportPage } from "../src/lib/notion-import";
import { cleanValue, OPTION_COLORS, parseConfig } from "../src/lib/props/registry";
import type { CalcFn, NumberFormat, OptionColor, Prop, PropConfig, PropOption, PropType } from "../src/lib/props/types";
import { madeThrough, resumeFrom, todayIn } from "../src/lib/recurrence";
import { defaultSpec, validateViewSpec, type Condition, type ViewSpec } from "../src/lib/views/spec";
import { db, schema } from "../src/server/db";
import { compileFormula, nextRowNumbers, recompute } from "../src/server/table-engine";
import { devUserEmail } from "./dev-user";

const NAME = "Polarein Internal";
const OLD_NAME = "Polarein Internal (old import)";
const TZ = "Asia/Kolkata";
const reset = process.argv.includes("--reset");
const EXPORT = process.argv.find((a) => a.startsWith("--export="))?.slice(9) ?? join(import.meta.dirname, "..", ".notion-export");
const { pages, pageDocs, databaseProps, databaseViews, rowLinks, rowTemplates, recurrences, teamspaces, teamspaceMembers, users } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Block = Record<string, unknown>;

/* ---------- people ---------- */

const [me] = await db.select().from(users).where(eq(users.email, devUserEmail()));
if (!me) throw new Error("No PBS_DEV_USER_EMAIL user; run pnpm db:seed first.");
const WS = me.workspaceId;
const people = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.workspaceId, WS), eq(users.active, true)));
const userByEmail = new Map(people.map((p) => [p.email.toLowerCase(), p.id]));
const userByName = new Map(people.map((p) => [p.name.toLowerCase(), p.id]));
const personOf = (who: string) => userByEmail.get(who.toLowerCase()) ?? userByName.get(who.toLowerCase()) ?? null;

/* ---------- the Notion export ---------- */

const SKIP = new Set(["4363fad0b55c804b94daf6861d1e975e" /* vdsgsd, a test page */]);
type Src = ExportPage & { rows?: string; dir: string };
const src = new Map<string, Src>();
for (const dir of ["hq", "internal"]) {
  const path = join(EXPORT, dir);
  if (!existsSync(path)) throw new Error(`Missing ${path}: export Notion there first.`);
  for (const f of readdirSync(path).filter((f) => f.endsWith(".md"))) {
    const text = readFileSync(join(path, f), "utf8");
    const p = parseExportFile(text);
    if (p && !SKIP.has(p.id)) src.set(p.id, { ...p, dir: path, rows: /^rows:\s*(\S+)/m.exec(text.split("\n---")[0])?.[1] });
  }
}
const hex = (s: string) => /([0-9a-f]{32})/i.exec(s.replace(/-/g, ""))?.[1].toLowerCase() ?? null;
const csvOf = (id: string) => {
  const p = src.get(id)!;
  const [head, ...body] = parseCsv(readFileSync(join(p.dir, p.rows!), "utf8"));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])) as Record<string, string>);
};
const urls = (v: string) => (v ? (JSON.parse(v) as string[]) : []);
/** Notion id (no dashes) → PBS page id, for every page, table and row that gets imported. Links resolve through it. */
const newId = new Map<string, string>();
const link = (nid: string) => (newId.has(nid) ? `/p/${newId.get(nid)}` : null);

/* Notion accounts (user://…) → PBS users, through People & Roles' Notion Account and Email columns. */
const P_PEOPLE = "e4bd3ffde9784665bcc3e043b4fb3b13";
const notionUser = new Map<string, string>();
for (const r of csvOf(P_PEOPLE)) for (const u of urls(r["Notion Account"])) if (personOf(r.Email)) notionUser.set(u.replace("user://", "").replace(/-/g, ""), personOf(r.Email)!);
const usersOf = (v: string) => urls(v).map((u) => notionUser.get(u.replace("user://", "").replace(/-/g, ""))).filter((x): x is string => Boolean(x));

/* ---------- page bodies: BlockNote blocks → the editor's Yjs format ---------- */

const dom = getDocument();
/** The editor's own blocks this script writes, with the same type and props as src/components/editor (only the Yjs shape matters here). */
const stub = (type: string, propSchema: Record<string, { default: string }>, inline = false) =>
  (createBlockSpec as (c: unknown, i: unknown) => () => unknown)(
    { type, propSchema, content: inline ? "inline" : "none" },
    {
      render: () => {
        const d = dom.createElement("div");
        return inline ? { dom: d, contentDOM: d } : { dom: d };
      },
    },
  )();
const editor = ServerBlockNoteEditor.create(
  {
    schema: BlockNoteSchema.create({
      blockSpecs: {
        ...defaultBlockSpecs,
        callout: stub("callout", { icon: { default: "icon:bulb" }, iconUrl: { default: "" } }, true),
        linkedView: stub("linkedView", { databaseId: { default: "" }, viewId: { default: "" } }),
        linkToPage: stub("linkToPage", { pageId: { default: "" }, title: { default: "" } }),
      } as typeof defaultBlockSpecs,
    }),
  },
  dom,
);
/** "- [ ] x" / "- [x] x" → check list items, whatever the Markdown parser made of them. */
function checks(bs: Block[]): Block[] {
  return bs.map((b) => {
    const c = b.content as { text?: string }[] | undefined;
    const m = b.type === "bulletListItem" && Array.isArray(c) && typeof c[0]?.text === "string" ? /^\[( |x)\]\s/i.exec(c[0].text) : null;
    if (m) b = { ...b, type: "checkListItem", props: { ...(b.props as object), checked: m[1] !== " " }, content: [{ ...c![0], text: c![0].text!.slice(m[0].length) }, ...c!.slice(1)] };
    return { ...b, children: checks((b.children as Block[]) ?? []) };
  });
}
type Part = string | Block | Block[];
async function toBlocks(parts: Part[]): Promise<Block[]> {
  const out: Block[] = [];
  for (const p of parts) {
    if (typeof p === "string") out.push(...checks((await editor.tryParseMarkdownToBlocks(p.trim())) as Block[]));
    else if (Array.isArray(p)) out.push(...p);
    else out.push(p);
  }
  return out;
}
const callout = (icon: string, text: string): Block => ({ type: "callout", props: { icon }, content: text });
const linkTo = (id: string, title: string): Block => ({ type: "linkToPage", props: { pageId: id, title } });

/* ---------- writing: pages, tables, rows, views ---------- */

let T!: Tx;
let TS!: string;
const lastPos = new Map<string | null, string | null>();
const nextPos = (parent: string | null) => {
  const p = generateKeyBetween(lastPos.get(parent) ?? null, null);
  lastPos.set(parent, p);
  return p;
};
const touch = () => ({ createdBy: me.id, lastEditedBy: me.id, lastEditedAt: new Date() });
const counts = { pages: 0, tables: 0, rows: 0, links: 0, views: 0, linkedViews: 0, bodies: 0 };

async function page(parent: string | null, title: string, icon: string | null, o: { id?: string; kind?: "page" | "database"; props?: Record<string, unknown> } = {}): Promise<string> {
  const [p] = await T.insert(pages)
    .values({ id: o.id, workspaceId: WS, teamspaceId: TS, parentId: parent, title, iconEmoji: icon, kind: o.kind ?? "page", props: o.props, position: nextPos(parent), ...touch() })
    .returning({ id: pages.id });
  if (o.kind !== "database") counts.pages++;
  return p.id;
}
async function doc(pageId: string, parts: Part[]) {
  const blocks = await toBlocks(parts);
  if (!blocks.length) return;
  const state = Buffer.from(Y.encodeStateAsUpdate(editor.blocksToYDoc(blocks as never, "document-store")));
  await T.insert(pageDocs).values({ pageId, state }).onConflictDoUpdate({ target: pageDocs.pageId, set: { state } });
  counts.bodies++;
}

type Opt = string | [string, OptionColor, PropOption["group"]?];
type Col = {
  name: string;
  type: PropType;
  /** CSV header the value comes from (default: name); or a function of the CSV record. */
  from?: string | ((r: Record<string, string>) => unknown);
  options?: Opt[];
  config?: PropConfig;
  description?: string;
  /** relation: the target table's key. */
  rel?: string;
  limit?: 1;
  rollup?: { via: string; target: string; fn: CalcFn; format?: NumberFormat };
  formula?: string;
};
type Tbl = { id: string; title: string; props: Prop[]; col: (name: string) => Prop; dirty: Set<Prop> };
const tables = new Map<string, Tbl>();
const INR: NumberFormat = { kind: "currency", currency: "INR", grouping: "indian", decimals: 0 };

function options(list: Opt[] = []): PropOption[] {
  return list.map((o, i) => {
    const [name, color, group] = typeof o === "string" ? [o, OPTION_COLORS[1 + (i % (OPTION_COLORS.length - 1))]] : o;
    return { id: `o${i + 1}`, name, color, ...(group ? { group } : {}) };
  });
}
async function addCol(t: Tbl, c: Col): Promise<Prop> {
  const id = crypto.randomUUID();
  let config: PropConfig = c.config ?? {};
  if (c.rel) config = { relation: { databaseId: tables.get(c.rel)!.id, pairedPropId: null, limit: c.limit ?? null } };
  if (c.rollup) {
    const via = t.col(c.rollup.via);
    const target = tables.get([...tables.entries()].find(([, x]) => x.id === via.config.relation!.databaseId)![0])!.col(c.rollup.target);
    config = { rollup: { relationPropId: via.id, targetPropId: target.id, fn: c.rollup.fn, ...(c.rollup.format ? { format: c.rollup.format } : {}) } };
  }
  if (c.formula) config = { formula: compileFormula(c.formula, [...t.props, { id, name: c.name, type: c.type, config: {} }], id) };
  const prop: Prop = { id, name: c.name, type: c.type, options: options(c.options), config: parseConfig(c.type, config), description: c.description ?? null };
  const last = t.props.length ? (await T.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.id, t.props.at(-1)!.id)))[0].p : null;
  await T.insert(databaseProps).values({ id, databasePageId: t.id, name: prop.name, type: prop.type, options: prop.options, config: prop.config, description: prop.description, position: generateKeyBetween(last, null) });
  t.props.push(prop);
  return prop;
}
async function table(key: string, parent: string | null, title: string, icon: string | null, cols: Col[], o: { id?: string; note?: string } = {}): Promise<Tbl> {
  const id = await page(parent, title, icon, { id: o.id, kind: "database", props: o.note ? { note: o.note } : undefined });
  const t: Tbl = {
    id,
    title,
    props: [],
    dirty: new Set(),
    col: (n) => {
      const p = t.props.find((x) => x.name === n);
      if (!p) throw new Error(`${title} has no column "${n}".`);
      return p;
    },
  };
  tables.set(key, t);
  for (const c of cols) await addCol(t, c);
  counts.tables++;
  return t;
}
/** Two relation columns that mirror each other. */
async function pair(a: Prop, b: Prop) {
  a.config.relation!.pairedPropId = b.id;
  b.config.relation!.pairedPropId = a.id;
  for (const p of [a, b]) await T.update(databaseProps).set({ config: p.config }).where(eq(databaseProps.id, p.id));
}

function optionId(t: Tbl, p: Prop, name: string): string {
  const n = name.trim();
  let o = p.options.find((x) => x.name.toLowerCase() === n.toLowerCase());
  if (!o) {
    o = { id: `o${p.options.length + 1}`, name: n.slice(0, 100), color: OPTION_COLORS[1 + (p.options.length % (OPTION_COLORS.length - 1))] };
    p.options.push(o);
    t.dirty.add(p);
  }
  return o.id;
}
function cell(t: Tbl, p: Prop, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === "" || (Array.isArray(raw) && !raw.length)) return null;
  let v: unknown = raw;
  switch (p.type) {
    case "select":
    case "status":
      v = optionId(t, p, String(raw));
      break;
    case "multi_select":
      v = (raw as string[]).map((s) => optionId(t, p, s));
      break;
    case "number":
      v = Number(raw);
      if (!Number.isFinite(v)) return null;
      break;
    case "checkbox":
      if (!(raw === true || raw === "__YES__")) return null;
      v = true;
      break;
    case "date":
      v = String(raw).slice(0, 10);
      break;
    case "person":
      v = [...new Set(Array.isArray(raw) ? raw : [raw])];
      break;
  }
  return cleanValue(p, v);
}

type RowIn = { id?: string; title: string; cells?: Record<string, unknown>; links?: Record<string, string[]>; body?: Part[]; createdAt?: Date };
async function rows(t: Tbl, list: RowIn[]): Promise<string[]> {
  if (!list.length) return [];
  const keys = generateNKeysBetween(null, null, list.length);
  const numbers = await nextRowNumbers(T, t.id, list.length);
  const inserted = await T.insert(pages)
    .values(
      list.map((r, i) => {
        const props: Record<string, unknown> = {};
        for (const [name, raw] of Object.entries(r.cells ?? {})) {
          const v = cell(t, t.col(name), raw);
          if (v !== null) props[t.col(name).id] = v;
        }
        return { id: r.id, workspaceId: WS, teamspaceId: TS, parentId: t.id, title: r.title, props, position: keys[i], rowNumber: numbers[i], ...touch(), ...(r.createdAt ? { createdAt: r.createdAt } : {}) };
      }),
    )
    .returning({ id: pages.id });
  const ids = inserted.map((r) => r.id);
  for (const [i, r] of list.entries()) {
    for (const [name, to] of Object.entries(r.links ?? {})) await linkRows(t.col(name), ids[i], to);
    if (r.body) await doc(ids[i], r.body);
  }
  for (const p of t.dirty) await T.update(databaseProps).set({ options: p.options }).where(eq(databaseProps.id, p.id));
  t.dirty.clear();
  counts.rows += ids.length;
  return ids;
}
async function linkRows(p: Prop, from: string, to: string[]) {
  const targets = [...new Set(to)].slice(0, p.config.relation?.limit ?? undefined);
  if (!targets.length) return;
  const keys = generateNKeysBetween(null, null, targets.length);
  await T.insert(rowLinks).values(targets.map((toRowId, i) => ({ propId: p.id, fromRowId: from, toRowId, position: keys[i], createdBy: me.id })));
  const paired = p.config.relation?.pairedPropId;
  if (paired) await T.insert(rowLinks).values(targets.map((toRowId) => ({ propId: paired, fromRowId: toRowId, toRowId: from, position: generateKeyBetween(null, null), createdBy: me.id }))).onConflictDoNothing();
  counts.links += targets.length;
}

/* views: `spec` names columns by name ("@Status"); they're swapped for ids here. */
const is = (t: Tbl, col: string, op: Condition["op"], value?: unknown): Condition => {
  const p = t.col(col);
  const v = typeof value === "string" && (p.type === "select" || p.type === "status") ? optionId(t, p, value) : value;
  return { propId: p.id, op, ...(v === undefined ? {} : { value: v }) };
};
const and_ = (...children: Condition[]) => ({ op: "and" as const, children });
const showOnly = (t: Tbl, names: string[]) => t.props.map((p) => ({ id: p.id, visible: p.type === "title" || names.includes(p.name) }));
let viewPos: string | null = null;
async function view(t: Tbl, name: string, spec: Partial<ViewSpec>, host?: string): Promise<Block | null> {
  const blockId = host ? crypto.randomUUID() : null;
  viewPos = generateKeyBetween(viewPos, null);
  const [v] = await T.insert(databaseViews)
    .values({ databasePageId: t.id, hostPageId: host ?? null, hostBlockId: blockId, name, spec: validateViewSpec({ ...defaultSpec(spec.type), ...spec }, t.props) as Record<string, unknown>, position: viewPos, createdBy: me.id })
    .returning({ id: databaseViews.id });
  if (!host) {
    counts.views++;
    return null;
  }
  counts.linkedViews++;
  return { id: blockId, type: "linkedView", props: { databaseId: t.id, viewId: v.id } };
}
const groupBy = (t: Tbl, col: string, extra: Record<string, unknown> = {}) => ({ propId: t.col(col).id, hideEmpty: false, order: "asc" as const, collapsed: [], ...extra });

/* ---------- the teamspace ---------- */

const report = await db.transaction(async (tx) => {
  T = tx;
  const named = await tx.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, WS), eq(teamspaces.name, NAME)));
  let ours: string | null = null;
  for (const t of named) {
    // Ours has the sections this script makes; anything else with the name is an older import.
    const marks = await tx.select({ title: pages.title }).from(pages).where(and(eq(pages.teamspaceId, t.id), isNull(pages.parentId), inArray(pages.title, ["Company handbook", "Announcements"])));
    if (marks.length === 2 && !ours) ours = t.id;
    else {
      await tx.update(teamspaces).set({ name: OLD_NAME, updatedAt: new Date() }).where(eq(teamspaces.id, t.id));
      console.log(`Renamed an older "${NAME}" teamspace to "${OLD_NAME}".`);
    }
  }
  if (ours && !reset) return { skipped: `"${NAME}" is already built (${ours}). Run with --reset to build it again.` };
  if (ours) {
    // References that would block deleting the pages: keep those records, drop the link to the page.
    const mine = sql`(select id from pages where teamspace_id = ${ours})`;
    for (const [t, c] of [["audit_log", "page_id"], ["outbox", "page_id"], ["files", "page_id"], ["proof_assets", "page_id"], ["recurrence_runs", "row_id"], ["row_templates", "content_page_id"]])
      await tx.execute(sql`update ${sql.identifier(t)} set ${sql.identifier(c)} = null where ${sql.identifier(c)} in ${mine}`);
    await tx.delete(pages).where(eq(pages.teamspaceId, ours));
    TS = ours;
  } else {
    const [t] = await tx
      .insert(teamspaces)
      .values({ workspaceId: WS, name: NAME, iconEmoji: "🏢", visibility: "closed", description: "Polarein's internal home: company handbook, policies, Performance OS, work and team operations.", createdBy: me.id })
      .returning({ id: teamspaces.id });
    TS = t.id;
  }
  await tx.update(teamspaces).set({ iconEmoji: "🏢", visibility: "closed", archivedAt: null, updatedAt: new Date() }).where(eq(teamspaces.id, TS));
  // Every active person is a member (the owner as owner), placed last in their sidebar.
  const have = new Set((await tx.select({ u: teamspaceMembers.userId }).from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, TS))).map((m) => m.u));
  for (const p of people.filter((p) => !have.has(p.id))) {
    const [{ max }] = await tx.select({ max: sql<string | null>`max(${teamspaceMembers.sidebarPosition} collate "C")` }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, p.id));
    await tx.insert(teamspaceMembers).values({ teamspaceId: TS, userId: p.id, role: p.id === me.id ? "owner" : "member", sidebarPosition: generateKeyBetween(max ?? null, null) });
  }
  await tx.update(teamspaceMembers).set({ role: "owner" }).where(and(eq(teamspaceMembers.teamspaceId, TS), eq(teamspaceMembers.userId, me.id)));
  await build();
  // Every table opens on a tab of its own, even where only linked views were made.
  const tabbed = new Set((await tx.select({ id: databaseViews.databasePageId }).from(databaseViews).where(isNull(databaseViews.hostPageId))).map((v) => v.id));
  for (const t of tables.values()) if (!tabbed.has(t.id)) await view(t, "All", { type: "table", loadLimit: 100 });
  return { teamspace: TS, members: people.length, ...counts };
});
console.log(JSON.stringify(report, null, 2));
process.exit(0);

/* ---------- what goes in it ---------- */

async function build() {
  // Notion ids of everything imported get their PBS ids up front, so links between pages resolve in any order.
  const P_PROJECTS = "aea96abbdceb4b61a615d4fbf74ad396", P_KPI = "191fa6d2018c4270ba2f6f3369cd2bd0", P_SKILLS = "707ade8b812846368846f01a96ba75b7";
  const P_TEAMSKILLS = "21d9c8af98a345a08256dd91bb45d74d", P_ATT = "9ea57c8f671e4fdcad578fff6856459d", P_TASKS = "43ab7a2d399a4af6aaecb20c221a8da6", P_NHC = "4293fad0b55c81fd8675dd36f348801c";
  const MPOS = "96f5174aeb2441b481386a3f85774330", HOME = "a663fad0b55c8354af5481e4c2449078", NHC1 = "4293fad0b55c81c6b45bce3fef4c0a76";
  const NAMING = "1f9d73ab97714697ac2eb9d70f060a30", CALENDAR = "41d3fad0b55c8148bce5ce3d2c2e5a10", NEW_PROJECT = "3ccba61ff33248389ec4de1190a48acc";
  const DBS = [P_PEOPLE, P_PROJECTS, P_KPI, P_SKILLS, P_TEAMSKILLS, P_ATT, P_TASKS, P_NHC];
  for (const p of src.values()) newId.set(p.id, crypto.randomUUID());
  const csv = new Map(DBS.map((d) => [d, csvOf(d)]));
  for (const list of csv.values()) for (const r of list) newId.set(hex(r.id)!, crypto.randomUUID());
  const bodyOf = (nid: string): Part[] | undefined => {
    const p = src.get(nid);
    const md = p && notionToMarkdown(p.body, link);
    return md ? [md] : undefined;
  };
  const rowIds = (v: string) => urls(v).map((u) => newId.get(hex(u) ?? "")).filter((x): x is string => Boolean(x));

  /* sections, in sidebar order (Announcements is a top-level table) */
  const home = await page(null, "Home", "🏠");
  const ann = await table("announcements", null, "Announcements", "📣", [
    { name: "Title", type: "title" },
    { name: "Date", type: "date" },
    { name: "Author", type: "person", config: { person: { limit: 1 } } },
    { name: "Audience", type: "select", options: ["Everyone", "Leadership", "Tech", "Design", "Interns"] },
    { name: "Pinned", type: "checkbox" },
  ], { note: "Company news and notices. Pin what everyone must see; the newest show first on Home." });
  const S = {
    home,
    perf: await page(null, "Performance OS", "🧭", { id: newId.get(MPOS) }),
    work: await page(null, "Work", "✅"),
    handbook: await page(null, "Company handbook", "📘"),
    policies: await page(null, "Policies", "📜"),
    onboarding: await page(null, "Onboarding & offboarding", "🚀"),
    sops: await page(null, "SOPs", "🛠"),
    team: await page(null, "Team directory", "👥"),
    okrs: await page(null, "OKRs & goals", "🎯"),
    meetings: await page(null, "Meetings", "🗓"),
    leave: await page(null, "Leave & holidays", "🏖"),
    it: await page(null, "IT & equipment", "💻"),
    tools: await page(null, "Tools & accounts", "🔑"),
    vendors: await page(null, "Vendors & partners", "🤝"),
    brand: await page(null, "Brand & assets", "🎨"),
    wiki: await page(null, "Wiki", "📚"),
    finance: await page(null, "Finance overview", "📈"),
  };
  // Links to Notion's Teamspace Home and the NHC1 page land on Work, where their content now lives.
  newId.set(HOME, S.work);
  newId.set(NHC1, S.work);

  /* ---------- Performance OS: the imported tables ---------- */

  const created = (r: Record<string, string>) => {
    const t = r.createdTime || r.Created;
    return t ? new Date(t.replace(" ", "T")) : undefined;
  };
  const noteOf = (nid: string) => notionToMarkdown(src.get(nid)!.body.split(/^## Properties/m)[0], () => null).replace(/\s+/g, " ").trim() || undefined;
  /** Imports a Notion table: columns as given (title first), rows in CSV order with their bodies, relations to tables imported before it. */
  async function importTable(nid: string, parent: string, icon: string | null, cols: Col[], o: { sort?: (a: Record<string, string>, b: Record<string, string>) => number; note?: string } = {}) {
    const t = await table(nid, parent, src.get(nid)!.title, icon, cols, { id: newId.get(nid), note: o.note ?? noteOf(nid) });
    const list = [...csv.get(nid)!];
    if (o.sort) list.sort(o.sort);
    const title = cols[0].from as string;
    await rows(
      t,
      list.map((r) => {
        const cells: Record<string, unknown> = {};
        const links: Record<string, string[]> = {};
        for (const c of cols.slice(1)) {
          if (c.type === "rollup" || c.type === "formula" || c.type === "unique_id" || c.type === "created_time") continue;
          const raw = typeof c.from === "function" ? c.from(r) : r[c.from ?? c.name];
          if (c.type === "relation") links[c.name] = rowIds(raw as string);
          else if (c.type === "person" && typeof raw === "string") cells[c.name] = usersOf(raw);
          else cells[c.name] = raw;
        }
        const nid = hex(r.id)!;
        return { id: newId.get(nid), title: r[title] ?? "", cells, links, body: bodyOf(nid), createdAt: created(r) };
      }),
    );
    return t;
  }
  const ROLES = ["CEO", "COO", "CTO", "Creative Director", "Tech Lead", "Software Developer", "Tech Intern", "Design intern", "Video Editor Intern"];
  const peopleT = await importTable(P_PEOPLE, S.perf, "👥", [
    { name: "Name", type: "title", from: "Name" },
    { name: "Role", type: "select", options: ROLES },
    { name: "Email", type: "email" },
    { name: "Employee ID", type: "text" },
    { name: "Active", type: "checkbox" },
    { name: "PBS account", type: "person", from: (r) => [personOf(r.Email)].filter(Boolean), config: { person: { limit: 1 } }, description: "This person's PBS sign-in (was their Notion account)." },
    { name: "Name Aliases", type: "text" },
    { name: "Slack User ID", type: "text" },
  ], { note: "One row per person: name, role, email and IDs. Tasks, projects and attendance link here." });
  await view(peopleT, "Active people", { type: "table", filter: and_(is(peopleT, "Active", "checked")), loadLimit: 100 });
  await view(peopleT, "By role", { type: "table", group: groupBy(peopleT, "Role", { hideEmpty: true }), loadLimit: 100 });
  const peopleEmail = new Map(csv.get(P_PEOPLE)!.map((r) => [newId.get(hex(r.id)!)!, r.Email]));

  const projT = await importTable(P_PROJECTS, S.perf, "🗂", [
    { name: "Project", type: "title", from: "Project" },
    { name: "Project Key", type: "text" },
    { name: "Status", type: "status", options: [["Setup Pending", "gray", "todo"], ["Active", "blue", "in_progress"], ["Paused", "amber", "in_progress"], ["Closed", "green", "complete"]] },
    { name: "Client / Business Unit", type: "text" },
    { name: "Vertical", type: "select" },
    { name: "Project Owner", type: "relation", rel: P_PEOPLE, limit: 1 },
    { name: "Project Manager / SPOCs", type: "relation", rel: P_PEOPLE },
    { name: "Team Members", type: "relation", rel: P_PEOPLE },
    { name: "Project Start", type: "date" },
    { name: "Project End", type: "date" },
    { name: "Review Start Date", type: "date" },
    { name: "Timezone", type: "text" },
    { name: "Delivery Hub", type: "url" },
    { name: "Approved Drive Folder", type: "url" },
    { name: "Slack Channel", type: "text" },
    { name: "Gmail Recipients", type: "text" },
    { name: "Teamspace URL", type: "text", description: "The project's Notion teamspace (a Notion address, kept for reference)." },
    { name: "External Automations Enabled", type: "checkbox" },
    { name: "Reminder Lead Hours", type: "number" },
    { name: "Material Score Drop", type: "number" },
  ], { note: "The project registry: one row per project with its owner, SPOCs and team." });
  await view(projT, "All projects", { type: "table", loadLimit: 100 });
  await view(projT, "Board by status", { type: "board", group: groupBy(projT, "Status") });
  // The registry's "new project" page in Notion was a template, not a project: it becomes this table's row template.
  const npPage = await page(S.perf, "Template — new project", "🧩", { id: newId.get(NEW_PROJECT) });
  await doc(npPage, bodyOf(NEW_PROJECT) ?? []);
  await T.insert(rowTemplates).values({ databasePageId: projT.id, name: "New project — setup pending", defaults: { [projT.col("Status").id]: projT.col("Status").options[0].id, [projT.col("Timezone").id]: "Asia/Calcutta" }, contentPageId: npPage, position: generateKeyBetween(null, null), createdBy: me.id });

  const kpiT = await importTable(P_KPI, S.perf, "🎯", [
    { name: "KPI", type: "title", from: "KPI" },
    { name: "KRA", type: "text" },
    { name: "Role", type: "select", options: ROLES.slice(0, 6) },
    { name: "Weight %", type: "number", description: "Percentage points: 15 means 15%." },
    { name: "Production-Ready KPI", type: "checkbox" },
  ], { note: "KPIs and KRAs per role with their weights. Tasks link to these." });
  await view(kpiT, "By role", { type: "table", group: groupBy(kpiT, "Role", { hideEmpty: true }), calcs: { [kpiT.col("Weight %").id]: "sum" }, loadLimit: 100 });

  const skillCols = (): Col[] => [
    { name: "Skill name", type: "title", from: "Skill name" },
    { name: "Description", type: "text" },
    { name: "Created by", type: "person", from: (r) => { const u = r["Created by"].replace("notion_user-", "").replace(/-/g, ""); return notionUser.has(u) ? [notionUser.get(u)] : []; }, config: { person: { limit: 1 } } },
  ];
  await importTable(P_SKILLS, S.perf, "🧠", skillCols(), { note: "Operating procedures for running Performance OS and its projects. Open a row for the full procedure." });
  await importTable(P_TEAMSKILLS, S.perf, "🧰", skillCols(), { note: "Team-wide procedures (SOPs and handoffs). Open a row for the full procedure." });

  const scrum: Opt[] = [["Present", "green"], ["Late", "amber"], ["Absent", "red"], ["Excused", "blue"], ["No Scrum", "gray"]];
  const attT = await importTable(P_ATT, S.perf, "🕘", [
    { name: "Attendance Record", type: "title", from: "Attendance Record" },
    { name: "Person", type: "relation", rel: P_PEOPLE, limit: 1 },
    { name: "Date", type: "date" },
    { name: "11 AM Scrum", type: "select", options: scrum },
    { name: "11 PM Review", type: "select", options: scrum },
    { name: "Role", type: "rollup", rollup: { via: "Person", target: "Role", fn: "show_unique" } },
    { name: "Projects", type: "relation", rel: P_PROJECTS },
    { name: "Notes / Evidence", type: "text" },
    { name: "Record Key", type: "text" },
  ], { sort: (a, b) => b.Date.localeCompare(a.Date) || a["Attendance Record"].localeCompare(b["Attendance Record"]), note: "One row per person per day (Asia/Calcutta) for the 11 AM scrum and 11 PM review. Blank means unknown, never absent." });
  await view(attT, "All attendance", { type: "table", sorts: [{ propId: attT.col("Date").id, dir: "desc" }], loadLimit: 100 });
  await view(attT, "This week", { type: "table", filter: and_(is(attT, "Date", "relative", { relative: "this_week" })), sorts: [{ propId: attT.col("Date").id, dir: "desc" }] });
  await view(attT, "By date", { type: "table", group: groupBy(attT, "Date", { bucket: "day", order: "desc" }), loadLimit: 100 });
  await recompute(T, { id: attT.id, workspaceId: WS }, null);

  // Policy and blueprint pages under Performance OS, in the order the Notion page lists them.
  const perfSrc = src.get(MPOS)!;
  const children = [...src.values()].filter((p) => p.parent === MPOS && p.kind === "page").sort((a, b) => {
    const at = (p: Src) => (perfSrc.body.replace(/-/g, "").indexOf(p.id) + 1 || 1e9);
    return at(a) - at(b) || a.title.localeCompare(b.title);
  });
  for (const p of children) {
    await page(S.perf, p.title, p.icon || "📄", { id: newId.get(p.id) });
    await doc(newId.get(p.id)!, bodyOf(p.id) ?? []);
  }

  /* ---------- Work: the task tables ---------- */

  const taskCols = (prefix: string): Col[] => [
    { name: "Task", type: "title", from: "Task" },
    { name: "Task ID", type: "unique_id", config: { uniqueId: { prefix } } },
    { name: "Status", type: "status", options: [["Not Started", "gray", "todo"], ["In Progress", "blue", "in_progress"], ["In Review", "purple", "in_progress"], ["Blocked", "red", "in_progress"], ["Done", "green", "complete"], ["Cancelled", "gray", "complete"]] },
    { name: "Priority", type: "select", options: [["P0 Critical", "red"], ["P1 High", "orange"], ["P2 Normal", "gray"]] },
    { name: "Module", type: "select" },
    { name: "Owner", type: "relation", rel: P_PEOPLE },
    { name: "Assignee", type: "person", from: (r) => rowIds(r.Owner).map((id) => personOf(peopleEmail.get(id) ?? "")).filter(Boolean), description: "The Owner's PBS account, for My tasks and reminders." },
    { name: "Project", type: "relation", rel: P_PROJECTS },
    { name: "Planned Start", type: "date" },
    { name: "Planned End", type: "date" },
    { name: "Actual Completion", type: "date" },
    { name: "Progress %", type: "number", config: { number: { kind: "percent", decimals: 0, display: "bar" } } },
    { name: "Output", type: "url" },
    { name: "Source", type: "url" },
    { name: "Delivery Phase", type: "select", options: ["Pre Delivery", "During Delivery", "Post Delivery"] },
    { name: "Origin", type: "select", options: ["Manual", "Meeting", "Promote", "Git"] },
    { name: "Feature ID", type: "text" },
    { name: "Sprint", type: "text" },
    { name: "Feature Description", type: "text" },
    { name: "UAT Criteria", type: "text" },
    { name: "Comments / Evidence", type: "text" },
    { name: "Blocker Note", type: "text" },
    { name: "Rework (#)", type: "number" },
    { name: "Rework Reason", type: "text" },
    { name: "CA (1-5)", type: "number" },
    { name: "Reviewer", type: "person" },
    { name: "Assigned By", type: "person" },
    { name: "KPI", type: "relation", rel: P_KPI },
    { name: "Sync Key", type: "text" },
    { name: "Created", type: "created_time" },
  ];
  const byTaskId = (a: Record<string, string>, b: Record<string, string>) => Number(a["Task ID"]) - Number(b["Task ID"]);
  const taskViews = async (t: Tbl) => {
    const open = [is(t, "Status", "is_not", "Done"), is(t, "Status", "is_not", "Cancelled")];
    const cols = showOnly(t, ["Task ID", "Status", "Priority", "Module", "Owner", "Planned End", "Actual Completion", "Progress %"]);
    await view(t, "All tasks", { type: "table", props: cols, loadLimit: 500, calcs: { [t.col("Task").id]: "count_all" } });
    await view(t, "Board by status", { type: "board", group: groupBy(t, "Status"), props: cols, loadLimit: 100 });
    await view(t, "My tasks", { type: "table", props: cols, filter: and_(is(t, "Assignee", "contains", { token: "me" }), ...open), sorts: [{ propId: t.col("Planned End").id, dir: "asc" }] });
    await view(t, "Calendar", { type: "calendar", calendar: { datePropId: t.col("Planned End").id, weekends: true, start: "monday" } });
    await view(t, "By module", { type: "table", props: cols, group: groupBy(t, "Module", { hideEmpty: true }), loadLimit: 100 });
    return open;
  };
  const tasksT = await importTable(P_TASKS, S.work, "✅", taskCols("PB"), { sort: byTaskId, note: "Polarein Brand delivery tasks: brand kit, website, social media and internal ops. Notion's scoring formulas (Days Late, Timeline/Rework/CA/Final Score) were not exported and are not recreated." });
  const openTasks = await taskViews(tasksT);
  const nhcT = await importTable(P_NHC, S.work, "🏘", taskCols("NHC"), { sort: byTaskId, note: "NHC One (Dhayari, Pune) interactive property tour: video generation, editing and the tour website. Live site: https://nhc-one-tour.web.app · Code: GitHub Polarein-Enterprises/real-estate (branch V1)." });
  await taskViews(nhcT);
  for (const nid of [NAMING, CALENDAR]) {
    const p = src.get(nid)!;
    await page(S.work, p.title.replace(/^🗓️\s*/, ""), nid === CALENDAR ? "🗓️" : "🏷️", { id: newId.get(nid) });
    await doc(newId.get(nid)!, bodyOf(nid) ?? []);
  }

  /* ---------- the organisation tables ---------- */

  const ex = (s: string) => `Example — replace: ${s}`;
  const today = todayIn(TZ);
  await rows(ann, [{ title: ex("Welcome to Polarein Internal"), cells: { Date: today, Author: [me.id], Audience: "Everyone", Pinned: true }, body: ["This is the company's internal home in PBS: the handbook, policies, Performance OS, tasks and team operations. Replace this example with your first real announcement."] }]);
  await view(ann, "Latest", { type: "table", sorts: [{ propId: ann.col("Pinned").id, dir: "desc" }, { propId: ann.col("Date").id, dir: "desc" }] });

  // Onboarding: one row per joiner; the "New joiner" template brings the checklist.
  const STEPS = ["Accounts created", "Equipment issued", "Handbook & policies read", "Buddy intro", "Tools access", "First-week goals set", "30-day check-in", "90-day review"];
  const onbT = await table("onboarding", S.onboarding, "Onboarding", "🧑‍🚀", [
    { name: "Joiner", type: "title" },
    { name: "Person", type: "person", config: { person: { limit: 1 } } },
    { name: "Role", type: "text" },
    { name: "Start date", type: "date" },
    { name: "Buddy", type: "person", config: { person: { limit: 1 } } },
    { name: "Manager", type: "person", config: { person: { limit: 1 } } },
    { name: "Status", type: "status", options: [["Not started", "gray", "todo"], ["Pre-joining", "amber", "in_progress"], ["First week", "blue", "in_progress"], ["First 90 days", "purple", "in_progress"], ["Complete", "green", "complete"]] },
    { name: "Steps done", type: "multi_select", options: STEPS, description: "Tick off as they're done; the row's checklist has the detail." },
  ], { note: "One row per new joiner. New → \"New joiner\" adds the full checklist to the row." });
  const onbChecklist = [
    "## Before day one",
    "- [ ] Confirm start date, role and manager\n- [ ] Pick a buddy\n- [ ] Create Google Workspace (email) account\n- [ ] Add to Slack and the right channels\n- [ ] Add to PBS (Settings ▸ Members) and the right teamspaces\n- [ ] Add a row in People & Roles\n- [ ] Prepare laptop and equipment (log it in IT assets)",
    "## Day one",
    "- [ ] Welcome and team introductions\n- [ ] Walk through the Company handbook\n- [ ] Read and acknowledge the Policies\n- [ ] Set up 2FA and the password manager\n- [ ] Tools access (GitHub, Figma, Drive…) per role\n- [ ] Join the 11 AM scrum and 11 PM review",
    "## First week",
    "- [ ] First tasks assigned in the task list, with owner and dates\n- [ ] Meet the buddy daily\n- [ ] Agree first-week goals",
    "## First 90 days",
    "- [ ] 30-day check-in with manager\n- [ ] KPIs and KRAs for the role agreed (KPI & KRA Catalog)\n- [ ] 90-day review",
  ];
  const onbTpl = await page(S.onboarding, "Template — new joiner checklist", "🧩");
  await doc(onbTpl, [callout("🧩", "This page is the body every new Onboarding row starts with (template \"New joiner\"). Edit it to change future checklists."), ...onbChecklist]);
  await T.insert(rowTemplates).values({ databasePageId: onbT.id, name: "New joiner", defaults: { [onbT.col("Status").id]: onbT.col("Status").options[0].id }, contentPageId: onbTpl, isDefault: true, position: generateKeyBetween(null, null), createdBy: me.id });
  await rows(onbT, [{ title: ex("New joiner"), cells: { Role: "Example role", Status: "Not started" }, body: onbChecklist }]);
  await view(onbT, "In progress", { type: "table", filter: and_(is(onbT, "Status", "is_not", "Complete")), sorts: [{ propId: onbT.col("Start date").id, dir: "asc" }] });
  await view(onbT, "Board", { type: "board", group: groupBy(onbT, "Status") });
  const offPage = await page(S.onboarding, "Offboarding checklist", "👋");
  await doc(offPage, [
    callout("👋", "Copy this checklist into a new page (or a task) for each person leaving. Run it with their manager."),
    "## Notice and handover\n- [ ] Last working day confirmed in writing\n- [ ] Handover plan: open tasks reassigned in the task lists\n- [ ] Knowledge handed over (Record-SOP-and-Handoff)\n- [ ] Client and vendor contacts informed where relevant",
    "## Access and equipment\n- [ ] Equipment returned and marked in IT assets\n- [ ] Google Workspace, Slack, GitHub, Figma and other tool access removed (Tools & accounts)\n- [ ] Removed from PBS teamspaces; PBS account deactivated\n- [ ] Shared passwords they knew rotated in the password manager",
    "## Records\n- [ ] People & Roles row marked inactive\n- [ ] Final settlement handled by the payroll owner (outside this teamspace)\n- [ ] Exit conversation held; notes kept private",
  ]);

  const sopT = await table("sops", S.sops, "SOP register", "🛠", [
    { name: "SOP", type: "title" },
    { name: "Owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Area", type: "select", options: ["Performance OS", "Delivery", "Operations", "Brand", "Tech", "People"] },
    { name: "Last reviewed", type: "date" },
    { name: "Status", type: "status", options: [["Draft", "gray", "todo"], ["Needs review", "amber", "in_progress"], ["Approved", "green", "complete"], ["Retired", "red", "complete"]] },
    { name: "Procedure", type: "url", description: "Where the procedure itself lives (the row body links to it too)." },
  ], { note: "Every standard operating procedure, with its owner and when it was last reviewed. Imported SOPs are marked Needs review." });
  const madhav = personOf("madhav@polarein.com");
  const sopRow = (title: string, area: string, nid: string, what: string) => ({
    title,
    cells: { Owner: madhav ? [madhav] : [], Area: area, Status: "Needs review", Procedure: `/p/${newId.get(nid)}` },
    body: [what, linkTo(newId.get(nid)!, title)] as Part[],
  });
  const skillRows = [...csv.get(P_SKILLS)!, ...csv.get(P_TEAMSKILLS)!];
  await rows(sopT, [
    ...skillRows.map((r) => sopRow(r["Skill name"], r["Skill name"] === "Record-SOP-and-Handoff" ? "Operations" : r["Skill name"] === "Operate-Cable-Connect" ? "Delivery" : "Performance OS", hex(r.id)!, r.Description)),
    sopRow("Task naming cadence & daily review handoff", "Delivery", NAMING, "How tasks are named and how the daily review hands work over."),
    sopRow("Internal ops: tracking and reporting SOP v0.1", "Operations", "4063fad0b55c8160ab62c124126b4c7e", "Tracking and reporting SOP v0.1 and the ops kit (a Polarein Brand task)."),
  ]);
  await view(sopT, "By area", { type: "table", group: groupBy(sopT, "Area", { hideEmpty: true }) });
  await view(sopT, "Due for review", { type: "table", filter: and_(is(sopT, "Status", "is_not", "Approved"), is(sopT, "Status", "is_not", "Retired")) });

  // OKRs: objectives and their key results, progress rolled up as the average of the key results.
  const objT = await table("objectives", S.okrs, "Objectives", "🎯", [
    { name: "Objective", type: "title" },
    { name: "Owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Quarter", type: "select", options: ["Q1 2027", "Q2 2027", "Q3 2027", "Q4 2027"] },
    { name: "Status", type: "status", options: [["Not started", "gray", "todo"], ["On track", "green", "in_progress"], ["At risk", "amber", "in_progress"], ["Off track", "red", "in_progress"], ["Done", "blue", "complete"]] },
  ], { note: "3–5 objectives a quarter. Progress is the average of its key results." });
  const krT = await table("keyresults", S.okrs, "Key results", "📏", [
    { name: "Key result", type: "title" },
    { name: "Objective", type: "relation", rel: "objectives", limit: 1 },
    { name: "Owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Progress", type: "number", config: { number: { kind: "percent", decimals: 0, display: "bar" } }, description: "0–100%: how far from the starting value to the target." },
    { name: "Start value", type: "text" },
    { name: "Target", type: "text" },
    { name: "Current", type: "text" },
    { name: "Due", type: "date" },
  ], { note: "Measurable results, each linked to one objective." });
  const krRel = await addCol(objT, { name: "Key results", type: "relation", rel: "keyresults" });
  await pair(krRel, krT.col("Objective"));
  await addCol(objT, { name: "Progress", type: "rollup", rollup: { via: "Key results", target: "Progress", fn: "average", format: { kind: "percent", decimals: 0, display: "bar" } } });
  const [obj] = await rows(objT, [{ title: ex("Ship the new Polarein website"), cells: { Quarter: "Q1 2027", Status: "Not started" }, body: ["Why this objective matters, in two lines. Replace this example."] }]);
  await rows(krT, [
    { title: ex("All pages live with no layout lag on phones"), cells: { Progress: 0, Target: "100% of pages" }, links: { Objective: [obj] } },
    { title: ex("Enquiries per month from the website"), cells: { Progress: 0, "Start value": "[baseline]", Target: "[target]" }, links: { Objective: [obj] } },
  ]);
  await recompute(T, { id: objT.id, workspaceId: WS }, null);
  await view(objT, "By quarter", { type: "table", group: groupBy(objT, "Quarter", { hideEmpty: true }) });
  await view(krT, "By objective", { type: "table", group: groupBy(krT, "Objective", { hideEmpty: true }) });

  // Meetings: a weekly Team sync row that repeats itself (7.2.18 recurring rows).
  const meetT = await table("meetings", S.meetings, "Meeting notes", "🗓", [
    { name: "Meeting", type: "title" },
    { name: "Date", type: "date" },
    { name: "Type", type: "select", options: ["Team sync", "Scrum", "Review", "Client", "1:1", "Planning", "Other"] },
    { name: "Attendees", type: "person" },
    { name: "Owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Notes", type: "text" },
    { name: "Action items", type: "text", description: "Short list; put owners and dates in the task list for anything real." },
  ], { note: "One row per meeting: notes, decisions and action items in the row." });
  const syncBody: Part[] = ["## Agenda\n1. Wins since last week\n2. Priorities this week (task lists)\n3. Blockers and help needed\n4. Announcements", "## Notes", "## Decisions", "## Action items\n- [ ] Owner — action — due date"];
  const syncTplPage = await page(S.meetings, "Template — team sync", "🧩");
  await doc(syncTplPage, syncBody);
  const syncDay = "2026-12-21"; // the Monday after this build; then every Monday
  const [syncTpl] = await T.insert(rowTemplates).values({ databasePageId: meetT.id, name: "Team sync", defaults: { [meetT.col("Type").id]: optionId(meetT, meetT.col("Type"), "Team sync"), [meetT.col("Owner").id]: { token: "me" } }, contentPageId: syncTplPage, position: generateKeyBetween(null, null), createdBy: me.id }).returning({ id: rowTemplates.id });
  const [syncRow] = await rows(meetT, [{ title: "Team sync", cells: { Date: syncDay, Type: "Team sync", Owner: [me.id], Attendees: people.map((p) => p.id) }, body: syncBody }]);
  const schedule = { rule: { freq: "week" as const, interval: 1, weekdays: [0] }, start: syncDay, end: null, count: null, datePropId: meetT.col("Date").id, templateId: syncTpl.id, leadDays: 1 };
  const lastMade = madeThrough(schedule, null, syncDay);
  await T.insert(recurrences).values({ workspaceId: WS, databasePageId: meetT.id, rowId: syncRow, ownerId: me.id, schedule, nextDate: resumeFrom(schedule, today, lastMade), lastMade });
  await view(meetT, "Latest", { type: "table", sorts: [{ propId: meetT.col("Date").id, dir: "desc" }] });
  await view(meetT, "Calendar", { type: "calendar", calendar: { datePropId: meetT.col("Date").id, weekends: false, start: "monday" } });

  const leaveT = await table("leave", S.leave, "Leave requests", "🏖", [
    { name: "Request", type: "title" },
    { name: "Person", type: "person", config: { person: { limit: 1 } } },
    { name: "From", type: "date" },
    { name: "To", type: "date" },
    { name: "Days", type: "number" },
    { name: "Type", type: "select", options: ["Casual", "Sick", "Earned", "Unpaid", "Comp-off", "Other"] },
    { name: "Status", type: "status", options: [["Requested", "amber", "todo"], ["Approved", "green", "complete"], ["Rejected", "red", "complete"], ["Cancelled", "gray", "complete"]] },
    { name: "Approver", type: "person", config: { person: { limit: 1 } } },
    { name: "Reason / notes", type: "text" },
  ], { note: "Ask for leave here: one row per request. Your approver changes the status. Entitlements are in Policies ▸ Leave policy." });
  await T.insert(rowTemplates).values({ databasePageId: leaveT.id, name: "My leave request", defaults: { [leaveT.col("Person").id]: { token: "me" }, [leaveT.col("Status").id]: leaveT.col("Status").options[0].id }, isDefault: true, position: generateKeyBetween(null, null), createdBy: me.id });
  await rows(leaveT, [{ title: ex("Leave request"), cells: { Type: "Casual", Status: "Requested", "Reason / notes": "Fill in Person, From, To, Days and Approver." } }]);
  await view(leaveT, "Pending approval", { type: "table", filter: and_(is(leaveT, "Status", "is", "Requested")), sorts: [{ propId: leaveT.col("From").id, dir: "asc" }] });
  await view(leaveT, "My leave", { type: "table", filter: and_(is(leaveT, "Person", "contains", { token: "me" })) });
  await view(leaveT, "Calendar", { type: "calendar", calendar: { datePropId: leaveT.col("From").id, weekends: true, start: "monday" } });
  const holT = await table("holidays", S.leave, "Holidays 2027", "🎉", [
    { name: "Holiday", type: "title" },
    { name: "Date", type: "date" },
    { name: "Type", type: "select", options: ["National", "Festival", "Optional", "Company"] },
    { name: "Observed", type: "checkbox" },
    { name: "Notes", type: "text" },
  ], { note: "The 2027 holiday list. Dates are left empty on purpose: fill in the confirmed dates and tick Observed." });
  await rows(holT, ["Republic Day", "Holi", "Independence Day", "Gandhi Jayanti", "Diwali", "Christmas"].map((h) => ({ title: h, cells: { Type: ["Republic Day", "Independence Day", "Gandhi Jayanti"].includes(h) ? "National" : "Festival", Notes: ex("confirm the date and whether we observe it") } })));
  await view(holT, "Calendar", { type: "calendar", calendar: { datePropId: holT.col("Date").id, weekends: true, start: "monday" } });

  const itT = await table("assets", S.it, "IT assets", "💻", [
    { name: "Item", type: "title" },
    { name: "Category", type: "select", options: ["Laptop", "Monitor", "Phone", "Accessory", "Software licence", "Other"] },
    { name: "Assigned to", type: "person", config: { person: { limit: 1 } } },
    { name: "Serial / asset tag", type: "text" },
    { name: "Purchase date", type: "date" },
    { name: "Warranty until", type: "date" },
    { name: "Status", type: "status", options: [["In stock", "gray", "todo"], ["Assigned", "blue", "in_progress"], ["In repair", "amber", "in_progress"], ["Retired", "red", "complete"]] },
    { name: "Notes", type: "text" },
  ], { note: "Every company device and who has it. Update on joining, leaving and repairs." });
  await rows(itT, [{ title: ex("Laptop"), cells: { Category: "Laptop", Status: "In stock", Notes: "Model, specs and condition." } }]);
  await view(itT, "By person", { type: "table", group: groupBy(itT, "Assigned to", { hideEmpty: true }) });
  await view(itT, "Board by status", { type: "board", group: groupBy(itT, "Status") });

  const toolT = await table("tools", S.tools, "Tools", "🔑", [
    { name: "Tool", type: "title" },
    { name: "Purpose", type: "text" },
    { name: "Owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Plan", type: "text" },
    { name: "Seats", type: "number" },
    { name: "Billing", type: "select", options: ["Free", "Monthly", "Annual", "Usage-based"] },
    { name: "Renewal date", type: "date" },
    { name: "Website", type: "url" },
    { name: "Notes", type: "text" },
  ], { note: "Tools we pay for or depend on, who owns each and when it renews. No passwords or secrets here: they belong in the password manager." });
  const tool = (title: string, purpose: string, url: string) => ({ title, cells: { Purpose: purpose, Website: url, Notes: "Fill in owner, plan, seats and renewal date." } });
  await rows(toolT, [
    tool("PBS", "This workspace: docs, tables, tasks", ""),
    tool("Google Workspace", "Email (Gmail), Drive, Calendar", "https://workspace.google.com"),
    tool("Slack", "Team chat and project channels", "https://slack.com"),
    tool("GitHub", "Code (Polarein-Enterprises)", "https://github.com"),
    tool("Figma", "Design files and reviews", "https://figma.com"),
    tool("Claude", "AI assistant and coding agent", "https://claude.ai"),
    tool("Cloudflare Pages", "Website previews (polarein-mobile.pages.dev)", "https://pages.cloudflare.com"),
    tool("Firebase", "Hosting for the NHC1 tour site", "https://firebase.google.com"),
    tool("Higgsfield", "AI video generation (NHC1)", "https://higgsfield.ai"),
    tool("Notion", "Previous workspace; being replaced by PBS", "https://notion.so"),
  ]);
  await view(toolT, "Renewals", { type: "table", filter: and_(is(toolT, "Renewal date", "not_empty")), sorts: [{ propId: toolT.col("Renewal date").id, dir: "asc" }] });

  const venT = await table("vendors", S.vendors, "Vendors & partners", "🤝", [
    { name: "Name", type: "title" },
    { name: "Type", type: "select", options: ["Vendor", "Partner", "Contractor", "Agency", "Freelancer"] },
    { name: "Service", type: "text" },
    { name: "Contact person", type: "text" },
    { name: "Email", type: "email" },
    { name: "Phone", type: "phone" },
    { name: "Our owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Status", type: "status", options: [["Evaluating", "gray", "todo"], ["Active", "green", "in_progress"], ["Paused", "amber", "in_progress"], ["Ended", "red", "complete"]] },
    { name: "Contract renewal", type: "date" },
    { name: "Notes", type: "text" },
  ], { note: "Everyone we buy from or deliver with. Contracts and rates live in Drive; link them in the row." });
  await rows(venT, [
    { title: "Doubleklick Designs", cells: { Type: "Partner", Status: "Active", Notes: "Avenue is delivered via Doubleklick Designs (from Project Configuration). Confirm contact details." } },
    { title: ex("Vendor"), cells: { Type: "Vendor", Status: "Evaluating", Service: "What they provide" } },
  ]);

  const budT = await table("budget", S.finance, "Budget", "📈", [
    { name: "Line item", type: "title" },
    { name: "Category", type: "select", options: ["Software & tools", "Equipment", "Marketing", "Travel", "Office", "Training", "Contractors", "Other"] },
    { name: "Month", type: "date", config: { date: { format: "month", time: "none", range: false } } },
    { name: "Budget", type: "number", config: { number: INR } },
    { name: "Actual", type: "number", config: { number: INR } },
    { name: "Variance", type: "formula", formula: 'prop("Budget") - prop("Actual")' },
    { name: "Owner", type: "person", config: { person: { limit: 1 } } },
    { name: "Notes", type: "text" },
  ], { note: "Operating budget against actuals by month and category. No salaries or payroll here: those stay in the private payroll teamspace." });
  await rows(budT, [{ title: ex("Software subscriptions"), cells: { Category: "Software & tools", Notes: "Enter the monthly budget and actual spend." } }]);
  await recompute(T, { id: budT.id, workspaceId: WS }, null);
  await view(budT, "By category", { type: "table", group: groupBy(budT, "Category", { hideEmpty: true }), calcs: { [budT.col("Budget").id]: "sum", [budT.col("Actual").id]: "sum" } });
  await view(budT, "By month", { type: "table", group: groupBy(budT, "Month", { bucket: "month", hideEmpty: true }), calcs: { [budT.col("Budget").id]: "sum", [budT.col("Actual").id]: "sum" } });

  /* ---------- section pages ---------- */

  const L = (id: string, title: string) => linkTo(id, title);
  await doc(S.home, [
    callout("👋", "Welcome to Polarein Internal — everything the company runs on, in one place. Start with the handbook if you're new."),
    "## Quick links",
    [L(S.handbook, "Company handbook"), L(S.policies, "Policies"), L(S.work, "Work"), L(S.perf, "Performance OS"), L(S.team, "Team directory"), L(S.leave, "Leave & holidays"), L(S.meetings, "Meetings"), L(S.wiki, "Wiki")],
    "## Announcements",
    (await view(ann, "Home — announcements", { type: "table", sorts: [{ propId: ann.col("Pinned").id, dir: "desc" }, { propId: ann.col("Date").id, dir: "desc" }], loadLimit: 10 }, S.home))!,
    "## My open tasks",
    (await view(tasksT, "Home — my open tasks", { type: "table", props: showOnly(tasksT, ["Status", "Priority", "Planned End"]), filter: and_(is(tasksT, "Assignee", "contains", { token: "me" }), ...openTasks), sorts: [{ propId: tasksT.col("Planned End").id, dir: "asc" }], loadLimit: 10 }, S.home))!,
    "## Open tasks — Polarein Brand",
    (await view(tasksT, "Home — open tasks", { type: "board", group: groupBy(tasksT, "Status", { hideEmpty: true }), filter: and_(...openTasks), loadLimit: 25 }, S.home))!,
    "## This week's attendance",
    (await view(attT, "Home — this week", { type: "table", filter: and_(is(attT, "Date", "relative", { relative: "this_week" })), sorts: [{ propId: attT.col("Date").id, dir: "desc" }], loadLimit: 25 }, S.home))!,
  ]);

  await doc(S.perf, [
    callout("🧭", "Performance OS, imported from Notion's Master Performance OS: people, projects, KPIs, attendance, skills and the operating policies. Below is the original guide."),
    ...(bodyOf(MPOS) ?? []),
  ]);

  await doc(S.work, [
    "Delivery work: the task lists, how tasks are named and reviewed, and the content calendar.",
    callout("✅", "Using the task list: one clear action per task. Confirm Owner, Status, Priority and planned dates; leave unknown assignments and dates blank. Use Module for the workstream (Brand Kit, Website, Social Media…). Update Progress %, Output, Comments / Evidence and Blocker Note as work changes. Record acceptance criteria in UAT Criteria and verify the output and Actual Completion before marking Done. Owner, Project and KPI link to the shared Performance OS tables; link only confirmed, relevant records."),
    "## Polarein Brand",
    (await view(tasksT, "Work — open", { type: "table", props: showOnly(tasksT, ["Task ID", "Status", "Priority", "Module", "Owner", "Planned End"]), filter: and_(...openTasks), loadLimit: 25 }, S.work))!,
    "## NHC1\nNHC One (Dhayari, Pune) interactive property tour: video generation, video editing and the tour website. Live site: [nhc-one-tour.web.app](https://nhc-one-tour.web.app) · Code: GitHub Polarein-Enterprises/real-estate (branch V1).",
    [L(nhcT.id, "Tasks — NHC1")],
    "## Process",
    [L(newId.get(NAMING)!, "Task naming cadence & daily review handoff"), L(newId.get(CALENDAR)!, "Content Calendar · Nov–Dec 2026 — context & links")],
  ]);

  const ph = (s: string) => `*[${s}]*`;
  await doc(S.handbook, [
    callout("📘", "Template: the bracketed parts are for the founders to fill in. The \"How we work\" section describes how the team already runs (from Performance OS)."),
    "## Welcome",
    `Welcome to Polarein. This handbook is how we work together: read it in your first week and come back to it whenever something is unclear. ${ph("A short welcome note from the founders.")}`,
    "## Mission and vision",
    `- **Mission:** ${ph("why Polarein exists, in one sentence")}\n- **Vision:** ${ph("what Polarein looks like in five years")}`,
    "## Values",
    `1. **${ph("Value one")}** — ${ph("what it looks like in practice")}\n2. **${ph("Value two")}** — ${ph("what it looks like in practice")}\n3. **${ph("Value three")}** — ${ph("what it looks like in practice")}`,
    "## What we do",
    `${ph("Services: brand, websites, design, technology…")} Current projects and their teams are in the Project Configuration table under Performance OS.`,
    "## How we work",
    "- **Daily rhythm:** an 11 AM scrum and an 11 PM review on weekdays, recorded in the Attendance table (Asia/Calcutta dates; blank means unknown, never absent).\n- **Weekly:** project reviews on Saturday, and the Monday Team sync (Meetings).\n- **Tasks:** every piece of work is a task with an owner, status, priority and planned dates in the task lists (Work). Done means the output is linked and verified, not just finished.\n- **Evidence:** outputs, links and decisions go into the task (Output, Comments / Evidence) so anyone can pick it up.\n- **Performance:** KPIs and KRAs per role are in the KPI & KRA Catalog; the scoring and review policy is under Performance OS.",
    "## Communication norms",
    `- **Slack** for day-to-day questions and project channels; **email** for clients and anything formal; **PBS** for tasks, decisions, docs and meeting notes.\n- Reply within ${ph("expected response time")} during working hours; mark urgent things clearly.\n- Decisions made in calls are written down in the meeting's row (Meetings) or the task.\n- Be clear, kind and direct; disagree on the work, not the person.`,
    "## Working hours and time zone",
    `- Time zone: **Asia/Calcutta (IST)**.\n- Core hours: ${ph("e.g. 11:00–19:00 IST")}; be reachable for the 11 AM scrum and 11 PM review.\n- Working days: ${ph("Monday–Saturday?")}\n- Leave, holidays and remote work: see Policies and Leave & holidays.`,
    "## Who to ask",
    "The Team directory lists everyone's role. For tools and access ask the tool's owner (Tools & accounts); for anything else ask your manager or buddy.",
    [L(S.policies, "Policies"), L(S.team, "Team directory"), L(S.tools, "Tools & accounts")],
  ]);

  const POLICIES: [string, string, string, [string, string[]][]][] = [
    ["Leave policy", "🏖", "how much leave people have and how to take it", [
      ["Leave types and entitlement", [`Casual leave: ${ph("number")} days a year`, `Sick leave: ${ph("number")} days a year`, `Earned / privilege leave: ${ph("number")} days a year, accrued ${ph("how")}`, `Other leave (unpaid, comp-off, parental, bereavement): ${ph("rules")}`]],
      ["Requesting leave", ["Add a row in Leave requests (Leave & holidays) with dates, days, type and approver.", `Give at least ${ph("number")} days' notice for planned leave; tell your manager the same day for sick leave.`, "Hand over open tasks before you go."]],
      ["Approval", [`Approver: ${ph("your manager / a founder")}`, "The approver sets the request to Approved or Rejected."]],
      ["Carry-forward and encashment", [ph("Whether unused leave carries over, the cap, and whether it can be encashed")]],
    ]],
    ["Holiday policy", "🎉", "which public holidays the company observes", [
      ["Holiday list", ["The list for each year is in the Holidays table (Leave & holidays), published by " + ph("date") + "."]],
      ["Optional holidays", [`Each person may take ${ph("number")} optional holidays from the list.`]],
      ["Working on a holiday", [ph("Comp-off or other arrangement, and who approves it")]],
    ]],
    ["Remote work policy", "🏡", "working away from an office", [
      ["Eligibility", [ph("Who can work remotely, and when")]],
      ["Availability", ["Attend the 11 AM scrum and 11 PM review.", `Be reachable on Slack during core hours (${ph("hours")}).`]],
      ["Workspace and equipment", ["Use company equipment where issued (IT assets).", "Work from a private, secure connection; no public Wi-Fi without a VPN " + ph("if required") + "."]],
    ]],
    ["Expenses & reimbursement", "🧾", "spending company money and getting it back", [
      ["What is reimbursable", [ph("Travel, client meetings, tools, equipment… and limits for each")]],
      ["Pre-approval", [`Get approval before spending more than ${ph("amount")} from ${ph("approver")}.`]],
      ["Claiming", ["Submit within " + ph("number") + " days with the original receipt or invoice.", `Claim through ${ph("form / email / table")}; reimbursed by ${ph("when")}.`]],
      ["Not reimbursable", [ph("List")]],
    ]],
    ["IT & security policy", "🔒", "keeping devices, accounts and data safe", [
      ["Accounts and passwords", ["Turn on two-factor authentication everywhere it's offered.", "Keep passwords in the company password manager " + ph("name") + "; never in PBS pages, Slack or email.", "Never share your account; ask the tool owner for your own access."]],
      ["Devices", ["Lock screens when away; keep the OS and browser updated.", "Report a lost or stolen device to " + ph("who") + " immediately."]],
      ["Software and data", ["Install only software you need for work " + ph("approval rule") + ".", "Keep client files in the approved Drive folders, not on personal accounts."]],
      ["Leaving the company", ["Access is removed on the last day (Offboarding checklist)."]],
    ]],
    ["Code of conduct", "🤝", "how we treat each other, clients and partners", [
      ["Respect", ["Treat everyone with respect; no harassment, discrimination or bullying of any kind."]],
      ["Raising a concern", [`Report concerns to ${ph("named person(s)")}; reports are handled confidentially and without retaliation.`, ph("Add any formal complaints process the company is required to have, reviewed by a qualified adviser")]],
      ["Conflicts of interest", ["Tell a founder about outside work or interests that could conflict with Polarein's."]],
      ["Confidentiality", ["Client and company information stays inside the company unless sharing is approved."]],
    ]],
    ["Data protection & privacy", "🛡", "personal data about the team, clients, applicants and enquirers", [
      ["What we hold", [ph("Team records, client contacts, job applicants, website enquiries… and where each is kept")]],
      ["Access", ["Need-to-know only. Applicants' and enquirers' details are not kept in this teamspace.", "Salary and payroll data stay in the private payroll teamspace."]],
      ["Retention", [`Keep personal data only as long as needed: ${ph("periods per type")}.`]],
      ["Incidents", [`Report a suspected leak or breach to ${ph("who")} at once.`]],
    ]],
  ];
  const policyIds: string[] = [];
  for (const [title, icon, about, sections] of POLICIES) {
    const id = await page(S.policies, title, icon);
    policyIds.push(id);
    await doc(id, [
      callout("📝", "Template — fill in the bracketed placeholders and have it approved before it applies. This is not legal advice; check anything with legal effect with a qualified adviser."),
      `## Purpose\nThis policy covers ${about}.`,
      `## Scope\nEveryone working with Polarein: ${ph("employees, interns, contractors")}.`,
      ...sections.map(([h, items]) => `## ${h}\n${items.map((i) => `- ${i}`).join("\n")}`),
      `## Owner and review\n- Owner: ${ph("name")}\n- Approved by: ${ph("name")} on ${ph("date")}\n- Effective from: ${ph("date")}\n- Next review: ${ph("date")}`,
      "## Acknowledgement\n- [ ] I have read and understood this policy",
    ]);
  }
  await doc(S.policies, ["Company policies, one page each. Each is a template until its owner fills it in and approves it; the approved date is at the bottom of each page.", POLICIES.map(([t], i) => L(policyIds[i], t))]);

  await doc(S.onboarding, [
    "Bringing people in and seeing them off well.",
    "## New joiners\nAdd a row for each joiner with **New** (template \"New joiner\" adds the checklist). Assign a buddy and move the status along.",
    (await view(onbT, "Onboarding — in progress", { type: "table", filter: and_(is(onbT, "Status", "is_not", "Complete")), loadLimit: 25 }, S.onboarding))!,
    "## Leavers",
    [L(offPage, "Offboarding checklist")],
  ]);
  await doc(S.sops, [
    "How we do recurring work, written down. Each SOP has an owner and a review date; imported procedures need a review before they're marked Approved.",
    (await view(sopT, "SOPs — all", { type: "table", loadLimit: 50 }, S.sops))!,
    "## Imported procedures",
    [...csv.get(P_SKILLS)!, ...csv.get(P_TEAMSKILLS)!].map((r) => L(newId.get(hex(r.id)!)!, r["Skill name"])),
    `Add a new SOP: write it as a page (or a row in Team skills), then add a row here. Use Record-SOP-and-Handoff to turn notes into an SOP.`,
  ]);

  const orgChart = await page(S.team, "Org chart", "🧬");
  const byRole = (role: string) => csv.get(P_PEOPLE)!.filter((r) => r.Role === role).map((r) => r.Name).join(", ") || ph("open");
  await doc(orgChart, [
    callout("🧬", "Roles from People & Roles. Reporting lines are not recorded yet: confirm them and add who reports to whom."),
    `## Leadership\n- **CEO:** ${byRole("CEO")}\n- **COO:** ${byRole("COO")}\n- **CTO:** ${byRole("CTO")}\n- **Creative Director:** ${byRole("Creative Director")}`,
    `## Technology\n- **Tech Lead:** ${byRole("Tech Lead")}\n- **Software Developer:** ${byRole("Software Developer")}\n- **Tech Interns:** ${byRole("Tech Intern")}`,
    `## Design and content\n- **Design intern:** ${byRole("Design intern")}\n- **Video Editor Intern:** ${byRole("Video Editor Intern")}`,
    `## Reporting lines\n${ph("e.g. Tech Lead → CTO; interns → their lead")}`,
  ]);
  await doc(S.team, [
    "Who's who. The list below is People & Roles (Performance OS): edit people there.",
    (await view(peopleT, "Team directory", { type: "table", filter: and_(is(peopleT, "Active", "checked")), props: showOnly(peopleT, ["Role", "Email", "PBS account", "Employee ID"]), sorts: [{ propId: peopleT.col("Role").id, dir: "asc" }], loadLimit: 50 }, S.team))!,
    [L(orgChart, "Org chart")],
  ]);
  await doc(S.okrs, [
    "Company objectives and their key results, by quarter. Each key result's Progress (0–100%) rolls up into its objective.",
    "## How to write them\n- 3–5 objectives a quarter; each is qualitative and inspiring.\n- 2–4 key results each; each is measurable, with a start value and a target.\n- Update Progress weekly in the Team sync.",
    (await view(objT, "OKRs — objectives", { type: "table", loadLimit: 25 }, S.okrs))!,
    (await view(krT, "OKRs — key results", { type: "table", group: groupBy(krT, "Objective", { hideEmpty: true }), loadLimit: 50 }, S.okrs))!,
  ]);
  await doc(S.meetings, [
    "Meeting notes: one row per meeting. The **Team sync** row repeats every Monday (a new row appears the day before, from the \"Team sync\" template).",
    "## Recurring meetings\n- **Team sync** — Mondays, everyone (Meeting notes)\n- **11 AM scrum** and **11 PM review** — weekdays; attendance goes in the Attendance table\n- **Project reviews** — Saturdays",
    (await view(meetT, "Meetings — latest", { type: "table", sorts: [{ propId: meetT.col("Date").id, dir: "desc" }], loadLimit: 25 }, S.meetings))!,
  ]);
  await doc(S.leave, [
    "Ask for leave and see who's away. The rules are in the Leave policy.",
    [L(policyIds[0], "Leave policy"), L(policyIds[1], "Holiday policy")],
    "## Who's away",
    (await view(leaveT, "Leave — upcoming", { type: "calendar", calendar: { datePropId: leaveT.col("From").id, weekends: true, start: "monday" } }, S.leave))!,
    "## Holidays 2027",
    (await view(holT, "Holidays — list", { type: "table", sorts: [{ propId: holT.col("Date").id, dir: "asc" }] }, S.leave))!,
  ]);
  await doc(S.it, [
    "Company devices and who has them. Log every device when it's bought, assigned, repaired or retired.",
    (await view(itT, "IT — all assets", { type: "table" }, S.it))!,
    [L(policyIds[4], "IT & security policy")],
  ]);
  await doc(S.tools, [
    callout("🔐", "No passwords, API keys or other secrets here. Passwords belong in the company password manager; this table only says which tools we use, who owns them and when they renew."),
    (await view(toolT, "Tools — all", { type: "table" }, S.tools))!,
    "## Getting access\nAsk the tool's owner. When someone leaves, the Offboarding checklist removes their access.",
  ]);
  await doc(S.vendors, ["Vendors, partners, contractors and agencies we work with.", (await view(venT, "Vendors — all", { type: "table" }, S.vendors))!]);
  // Brand tasks from Tasks — Polarein Brand: guidelines, logos and assets, the website views.
  const brandLinks = ["31777e9c89fc4ca2b8fd61ad484a8247", "40c3fad0b55c81c1898ee77d9b9f378e", "40d3fad0b55c8122a864cc0ea039c215", "40d3fad0b55c812b9ccac89719f821c3", "40d3fad0b55c8159a1e4e5317f6789ec", "8b9a22eee09b4939b01329b9d8837246"]
    .filter((nid) => src.has(nid))
    .map((nid) => L(newId.get(nid)!, src.get(nid)!.title));
  await doc(S.brand, [
    callout("🎨", "The brand guidelines in one place. Sections below are placeholders: add the approved files and values. Work on the brand is tracked in Tasks — Polarein Brand."),
    "## Logo\n" + ph("Primary logo, mark and wordmark files (upload or link the Drive folder); clear space and minimum size; don'ts."),
    "## Colours\n" + ph("Primary and secondary colours with HEX / RGB values."),
    "## Typography\n" + ph("Web font and fallbacks, heading and body styles."),
    "## Imagery\n" + ph("Photo and illustration direction; team portraits."),
    "## Voice and tone\n" + ph("How Polarein sounds; words we use and avoid."),
    "## Related work",
    brandLinks,
  ]);
  const wiki: [string, string, Part[]][] = [
    ["How to use PBS", "🧑‍💻", ["## Pages and tables\nEverything is a page; tables are pages whose rows are pages too. Open a row to write in it.", "## Views\nEach table has tabs (views): table, board, calendar. **My tasks** shows tasks assigned to you. Change a view's filter without affecting others' views by making a personal view.", "## Templates and repeats\n**New ▾** on a table offers its row templates (e.g. New joiner). A row can repeat itself (⋯ ▸ Repeat), like the weekly Team sync.", "## Linking\nType @ to mention a person or page; use /linked view to show a table on any page."]],
    ["How to add and update a task", "✅", ["1. Open the task list in Work and press **New**.\n2. Write one clear action as the title.\n3. Set Owner (and Assignee), Status, Priority, Module and the planned dates.\n4. Add acceptance criteria in UAT Criteria.\n5. As you work, update Progress %, Output and Comments / Evidence; note blockers in Blocker Note.\n6. Mark Done only once the output is linked and verified.", [L(newId.get(NAMING)!, "Task naming cadence & daily review handoff")]]],
    ["How to request leave", "🏖", ["1. Open Leave requests (Leave & holidays) and press **New** — you're filled in as the person.\n2. Add From, To, Days, Type and your Approver.\n3. Hand over your open tasks.\n4. Your approver sets the status.", [L(policyIds[0], "Leave policy")]]],
    ["How to claim an expense", "🧾", ["1. Check what's reimbursable in the expenses policy.\n2. Get pre-approval if it's over the limit.\n3. Keep the receipt and submit it as the policy says.", [L(policyIds[3], "Expenses & reimbursement")]]],
    ["How to set up a new project", "🗂", ["1. Add the project in Project Configuration (New ▸ \"New project — setup pending\").\n2. Create the project's own private teamspace and invite its team.\n3. Follow Onboard-Project.", [L(newId.get("cad7234bc94d4727bf23baf6dbfec420")!, "Onboard-Project")]]],
  ];
  const wikiIds: string[] = [];
  for (const [title, icon, body] of wiki) {
    const id = await page(S.wiki, title, icon);
    wikiIds.push(id);
    await doc(id, body);
  }
  await doc(S.wiki, ["How-tos and answers to common questions. Add a page for anything you've explained twice.", wiki.map(([t], i) => L(wikiIds[i], t))]);
  await doc(S.finance, [
    callout("🔒", "Budgets and spend only. Salaries and payroll are not kept here: they stay in the private payroll teamspace."),
    "Plan the month's budget by category and record actual spend; Variance = Budget − Actual.",
    (await view(budT, "Finance — by category", { type: "table", group: groupBy(budT, "Category", { hideEmpty: true }), calcs: { [budT.col("Budget").id]: "sum", [budT.col("Actual").id]: "sum", [budT.col("Variance").id]: "sum" } }, S.finance))!,
  ]);
}

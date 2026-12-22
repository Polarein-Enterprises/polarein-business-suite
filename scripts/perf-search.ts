/*
 * 7.7 SN-4 perf check: 100,000 English and Hindi documents (pages + table rows, some with hidden-field text) in a throw-away
 * organisation "ZZ perf" on the dev DB, then 200 timed queries per path and language through searchWorkspace and quickSearch as a member.
 * Everything is deleted afterwards, even on error. Dev DB only: refuses a non-localhost DATABASE_URL.
 *   pnpm exec tsx --env-file=.env scripts/perf-search.ts        (DOCS=20000 for a quicker run)
 * Target (PRD SN-4): p95 under 1 s. Over it: stop and report, do not change the search code.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { as, load } from "../src/server/search/test-world"; // installs the server-only / session stubs
import { buildPageSearchDoc, type SearchDoc } from "../src/server/search/doc-builder";
import { buildTsvLiteral } from "../src/lib/search/tsv";
import { purgeAuditLog } from "../src/server/test-support/purge-audit";

if (!/@?(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("perf-search runs on the local dev database only");
const DOCS = Number(process.env.DOCS ?? 100_000);
const RUNS = 200;
const TARGET_MS = 1000;
const { db } = load<typeof import("../src/server/db/index")>("db/index");
const S = load<typeof import("../src/server/search/workspace-search")>("search/workspace-search");
const Q = load<typeof import("../src/server/search/quick-search")>("search/quick-search");
const schema = await import("../src/server/db/schema");

// Deterministic pseudo-random, so two runs search the same things.
let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const zipf = <T,>(a: T[]) => a[Math.floor(a.length * rnd() ** 2.5)]; // common words first

const EN0 = "invoice quarterly budget meeting project client report review plan design launch sprint release customer payment contract hiring policy travel office vendor roadmap feature support security backup server deploy database migration analytics revenue forecast training onboarding survey proposal agenda minutes decision risk milestone deadline approval workflow template calendar task owner status priority budget summary update notes draft final".split(" ");
const SUF = ["al", "ing", "ed", "er", "ion", "ize", "ment", "ive", "ly", "s"];
const EN = [...new Set([...EN0, ...EN0.flatMap((w) => SUF.map((s) => w + s)), ...Array.from({ length: 6000 }, () => pick(EN0).slice(0, 3 + Math.floor(rnd() * 3)) + pick(["tra", "vel", "mon", "kar", "lin", "dex", "por", "ven"]) + pick(SUF))])];
const HI0 = "मिठाई दुकान दीवाली किला हँसी बहुत काम बैठक रिपोर्ट योजना ग्राहक भुगतान अनुबंध नीति यात्रा कार्यालय विक्रेता सुरक्षा सर्वर डेटाबेस राजस्व पूर्वानुमान प्रशिक्षण सर्वेक्षण प्रस्ताव निर्णय जोखिम समय सीमा स्वीकृति कैलेंडर कार्य स्थिति प्राथमिकता सारांश नोट्स मसौदा अंतिम परियोजना समीक्षा बजट चालान त्रैमासिक नया पुराना कंपनी कर्मचारी वेतन छुट्टी शाखा खाता बिक्री खरीद माल गोदाम परिवहन".split(" ");
const HSUF = ["ों", "ें", "ी", "ा", "े", "ता", "कार", "वाला", "पन", "ीय"];
const HI = [...new Set([...HI0, ...HI0.flatMap((w) => HSUF.map((s) => w + s)), ...Array.from({ length: 4000 }, () => pick(HI0).slice(0, 2 + Math.floor(rnd() * 3)) + pick(["न", "र", "ल", "म", "क", "त"]) + pick(HSUF))])];
const sentence = (vocab: string[], n: number) => Array.from({ length: n }, () => zipf(vocab)).join(" ") + (vocab === HI ? "।" : ".");
const text = (vocab: string[], mean: number) => {
  const sents = 1 + Math.floor(rnd() * mean);
  return Array.from({ length: sents }, () => sentence(vocab, 5 + Math.floor(rnd() * 10))).join(" ");
};

/** A JS array as ONE json parameter (drizzle would expand it into a record list). */
const A = (a: unknown[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(a)}::jsonb))`;

const wsName = "ZZ perf";
async function cleanup() {
  const ws = [...(await db.execute<{ id: string }>(sql`select id from workspaces where name = ${wsName}`))].map((r) => r.id);
  for (const id of ws) {
    await db.execute(sql`delete from search_documents where workspace_id = ${id}`);
    await db.execute(sql`delete from search_index_state where workspace_id = ${id}`);
    await purgeAuditLog(db, [id]);
    await db.execute(sql`delete from files where workspace_id = ${id}`);
    await db.execute(sql`update pages set parent_id = null where workspace_id = ${id}`);
    await db.execute(sql`delete from pages where workspace_id = ${id}`);
    await db.execute(sql`delete from teamspace_members where teamspace_id in (select id from teamspaces where workspace_id = ${id})`);
    await db.execute(sql`delete from teamspaces where workspace_id = ${id}`);
    await db.execute(sql`delete from users where workspace_id = ${id}`);
    await db.execute(sql`delete from workspaces where id = ${id}`);
  }
}

const pct = (a: number[], p: number) => a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
const rows: string[] = [];
let overall = 0;
try {
  await cleanup(); // a failed earlier run
  const [ws] = await db.insert(schema.workspaces).values({ name: wsName }).returning();
  const mkUser = (name: string, role: "owner" | "member") => db.insert(schema.users).values({ workspaceId: ws.id, email: `${name}-${Date.now()}@example.com`, name, role }).returning().then((r) => r[0]);
  const owner = await mkUser("perf-owner", "owner");
  const member = await mkUser("perf-member", "member");
  const ts: (typeof schema.teamspaces.$inferSelect)[] = [];
  for (const [i, vis] of (["open", "open", "open", "private"] as const).entries()) {
    const [t] = await db.insert(schema.teamspaces).values({ workspaceId: ws.id, name: `ZZ perf ${i}`, visibility: vis, createdBy: owner.id }).returning();
    await db.insert(schema.teamspaceMembers).values({ teamspaceId: t.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    if (vis === "open") await db.insert(schema.teamspaceMembers).values({ teamspaceId: t.id, userId: member.id, role: "member", sidebarPosition: "a0" });
    ts.push(t);
  }
  // 40 tables (one per ~2,500 docs); half the documents are rows of them, with a text column and a hidden one.
  const props = [{ id: "c1", name: "Notes", type: "text" }, { id: "c2", name: "Private", type: "text" }] as never[];
  const tables = Array.from({ length: 40 }, (_, i) => ({ id: randomUUID(), ts: ts[i % 4] }));
  await db.execute(sql`insert into pages (id, workspace_id, created_by, position, title, teamspace_id, kind, last_edited_at, last_edited_by)
    select * from unnest(${A(tables.map((t) => t.id))}::uuid[], ${A(tables.map(() => ws.id))}::uuid[], ${A(tables.map(() => owner.id))}::uuid[], ${A(tables.map((_, i) => "a" + i))}::text[], ${A(tables.map((_, i) => `ZZ table ${i}`))}::text[], ${A(tables.map((t) => t.ts.id))}::uuid[], ${A(tables.map(() => "database"))}::text[], ${A(tables.map(() => new Date().toISOString()))}::timestamptz[], ${A(tables.map(() => owner.id))}::uuid[])`);

  const t0 = performance.now();
  const BATCH = 2000;
  for (let off = 0; off < DOCS; off += BATCH) {
    const n = Math.min(BATCH, DOCS - off);
    const recs = Array.from({ length: n }, (_, k) => {
      const hindi = rnd() < 0.5;
      const row = rnd() < 0.5;
      const tb = row ? pick(tables) : null;
      const id = randomUUID();
      const v = hindi ? HI : EN;
      const title = Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => zipf(v)).join(" ");
      const edited = new Date(Date.now() - Math.floor(rnd() * 365 * 864e5));
      const tsId = (tb ? tb.ts : ts[Math.floor(rnd() * 4)]).id;
      const doc: SearchDoc = buildPageSearchDoc({
        id, workspaceId: ws.id, teamspaceId: tsId, parentId: tb?.id ?? null, kind: "page", title,
        props: row ? { c1: text(v, 2), c2: rnd() < 0.2 ? text(v, 1) : "" } : null, computed: null, lastEditedAt: edited, lastEditedBy: owner.id,
        table: row ? (props as never) : null, state: null,
      }, new Set(["c2"]));
      if (!row) { // a page body: 1 to 40 sentences, skewed short
        doc.bodyText = text(v, 1 + Math.floor(rnd() ** 2 * 40));
        doc.tsvBody = buildTsvLiteral(doc.bodyText);
      }
      return { id, tb, tsId, title, edited, doc };
    });
    const col = <T,>(f: (r: (typeof recs)[number]) => T) => recs.map(f);
    await db.execute(sql`insert into pages (id, workspace_id, created_by, position, title, teamspace_id, parent_id, kind, last_edited_at, last_edited_by)
      select * from unnest(${A(col((r) => r.id))}::uuid[], ${A(col(() => ws.id))}::uuid[], ${A(col(() => owner.id))}::uuid[], ${A(col(() => "b"))}::text[], ${A(col((r) => r.title))}::text[], ${A(col((r) => r.tsId))}::uuid[], ${A(col((r) => r.tb?.id ?? null))}::uuid[], ${A(col(() => "page"))}::text[], ${A(col((r) => r.edited.toISOString()))}::timestamptz[], ${A(col(() => owner.id))}::uuid[])`);
    const D = (f: (d: SearchDoc) => unknown) => recs.map((r) => f(r.doc));
    await db.execute(sql`insert into search_documents (workspace_id, entity_type, entity_id, page_id, teamspace_id, table_id, title, title_norm, body_text, body_hidden_text, sections, tsv, tsv_hidden, source_updated_at, source_editor_id)
      select w, et, e, e, t, tb, ti, tn, bt, bh, '[]'::jsonb, tt::tsvector || tb2::tsvector, th::tsvector, su, se
      from unnest(${A(D((d) => d.workspaceId))}::uuid[], ${A(D((d) => d.entityType))}::text[], ${A(D((d) => d.entityId))}::uuid[], ${A(D((d) => d.teamspaceId))}::uuid[], ${A(D((d) => d.tableId))}::uuid[], ${A(D((d) => d.title))}::text[], ${A(D((d) => d.titleNorm))}::text[],
        ${A(D((d) => d.bodyText))}::text[], ${A(D((d) => d.bodyHiddenText))}::text[], ${A(D((d) => d.tsvTitle))}::text[], ${A(D((d) => d.tsvBody))}::text[], ${A(D((d) => d.tsvHidden))}::text[], ${A(D((d) => d.sourceUpdatedAt?.toISOString() ?? null))}::timestamptz[], ${A(D((d) => d.sourceEditorId))}::uuid[])
        as x(w, et, e, t, tb, ti, tn, bt, bh, tt, tb2, th, su, se)`);
    if ((off / BATCH) % 10 === 0) console.log(`seeded ${off + n} / ${DOCS}  (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  }
  await db.execute(sql`analyze pages; analyze search_documents`);
  console.log(`seeded ${DOCS} documents in ${((performance.now() - t0) / 1000).toFixed(0)} s`);

  const [{ n: docs }] = [...(await db.execute<{ n: number }>(sql`select count(*)::int n from search_documents where workspace_id = ${ws.id}`))];
  const size = [...(await db.execute<{ t: string; h: string; i: string }>(sql`select pg_size_pretty(pg_table_size('search_documents')) t, pg_size_pretty(pg_indexes_size('search_documents')) i, '' h`))][0];

  // Query sets: words taken from the vocabulary, so most of them hit something.
  const typo = (w: string) => w.slice(0, 2) + w.slice(3, 4) + w.slice(2, 3) + w.slice(4); // transposed letters
  const sets = (v: string[], hindi: boolean) => {
    const mk = (kind: string, f: () => string) => Array.from({ length: RUNS / 5 }, () => ({ kind, q: f() }));
    return [
      ...mk("one word", () => zipf(v)),
      ...mk("phrase", () => `"${zipf(v)} ${zipf(v)}"`),
      ...mk("prefix", () => { const w = zipf(v); return Array.from(w).slice(0, Math.max(2, Math.ceil(Array.from(w).length / 2))).join(""); }),
      ...mk("misspelling", () => (hindi ? (() => { const a = Array.from(zipf(v)); return a.slice(0, -1).join("") + "क"; })() : typo(pick(EN0.filter((w) => w.length >= 6))))),
      ...mk("8 words", () => Array.from({ length: 8 }, () => zipf(v)).join(" ")),
    ];
  };
  as(member as never);
  const time = async (fn: () => Promise<unknown>) => { const t = performance.now(); await fn(); return performance.now() - t; };
  const header = `${"path".padEnd(16)}${"language".padEnd(9)}${"kind".padEnd(12)}${"n".padStart(4)}${"p50".padStart(8)}${"p95".padStart(8)}${"max".padStart(8)}`;
  console.log(`\n${docs} documents (${size.t} table, ${size.i} indexes)\n${header}`);
  for (const [path, run] of [["searchWorkspace", (q: string) => S.searchWorkspace(member as never, q, { meetings: false })], ["quickSearch", (q: string) => Q.quickSearch(member as never, q, { budgetMs: 60_000 })]] as const) {
    for (const [lang, v] of [["English", EN], ["Hindi", HI]] as const) {
      const qs = sets(v, lang === "Hindi");
      await run(qs[0].q); // warm-up
      const all: number[] = [];
      const byKind = new Map<string, number[]>();
      for (const { kind, q } of qs) {
        const ms = await time(() => run(q));
        all.push(ms);
        byKind.set(kind, [...(byKind.get(kind) ?? []), ms]);
      }
      const line = (k: string, a: number[]) => {
        a = [...a].sort((x, y) => x - y);
        const l = `${path.padEnd(16)}${lang.padEnd(9)}${k.padEnd(12)}${String(a.length).padStart(4)}${pct(a, 50).toFixed(0).padStart(8)}${pct(a, 95).toFixed(0).padStart(8)}${a[a.length - 1].toFixed(0).padStart(8)}`;
        rows.push(l);
        console.log(l);
      };
      for (const [k, a] of byKind) line(k, a);
      line("ALL", all);
      overall = Math.max(overall, pct([...all].sort((x, y) => x - y), 95));
    }
  }
  console.log(`\nworst p95 across paths and languages: ${overall.toFixed(0)} ms  ->  ${overall < TARGET_MS ? "PASS (under 1 s)" : "FAIL (over 1 s): stop, report plans, do not add Meilisearch"}`);
  console.log(`index: ${size.t} table + ${size.i} indexes (search_documents, includes any other workspaces' rows)`);
} finally {
  await cleanup();
  const left = [...(await db.execute<{ w: number; p: number; s: number; a: number }>(sql`select
    (select count(*) from workspaces where name = ${wsName})::int w,
    (select count(*) from pages where title like 'ZZ table %' and workspace_id not in (select id from workspaces))::int p,
    (select count(*) from search_documents where workspace_id not in (select id from workspaces))::int s, 0 a`))][0];
  const ws2 = [...(await db.execute<{ n: number }>(sql`select count(*)::int n from users where email like 'perf-%@example.com'`))][0].n;
  console.log(`cleanup check: "ZZ perf" workspaces ${left.w}, orphan search docs ${left.s}, leftover perf users ${ws2}`);
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
}

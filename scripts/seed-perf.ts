/*
 * Perf check (workspace-plan §3.5): a 10,000-row × 30-property table "ZZ Perf 10k" in the dev user's My pages.
 *   pnpm tsx --env-file=.env scripts/seed-perf.ts            create it (replaces an earlier one)
 *   pnpm tsx --env-file=.env scripts/seed-perf.ts --delete   remove it for good
 * Rows: 10k; cells are deterministic, so timings compare across runs.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { db, schema } from "../src/server/db";

const TITLE = "ZZ Perf 10k";
const ROWS = Number(process.env.ROWS ?? 10_000);
const email = process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com";
const { pages, databaseProps, users } = schema;

const [user] = await db.select().from(users).where(eq(users.email, email));
if (!user) throw new Error(`No user ${email}; run pnpm db:seed first.`);

// Remove an earlier copy (rows cascade through parent_id).
const old = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.title, TITLE), eq(pages.ownerId, user.id), isNull(pages.teamspaceId), eq(pages.kind, "database")));
for (const o of old) await db.delete(pages).where(eq(pages.id, o.id));
if (old.length) console.log(`Deleted ${old.length} earlier "${TITLE}"`);
if (process.argv.includes("--delete")) process.exit(0);

const people = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, user.workspaceId))).map((u) => u.id);
const opts = (names: string[]) => names.map((name, i) => ({ id: `o${i}`, name, color: (["gray", "blue", "green", "amber", "red", "purple"] as const)[i % 6], ...(names.length === 3 ? { group: (["todo", "in_progress", "complete"] as const)[i] } : {}) }));
type Def = { name: string; type: string; options?: ReturnType<typeof opts> };
const defs: Def[] = [
  { name: "Name", type: "title" },
  { name: "Status", type: "status", options: opts(["Not started", "In progress", "Done"]) },
  { name: "Priority", type: "select", options: opts(["Low", "Medium", "High", "Urgent"]) },
  { name: "Tags", type: "multi_select", options: opts(["Design", "Eng", "Ops", "Sales", "Legal"]) },
  { name: "Owner", type: "person" },
  { name: "Reviewer", type: "person" },
  ...Array.from({ length: 10 }, (_, i): Def => ({ name: `Amount ${i + 1}`, type: "number" })),
  ...Array.from({ length: 5 }, (_, i): Def => ({ name: `Date ${i + 1}`, type: "date" })),
  ...Array.from({ length: 3 }, (_, i): Def => ({ name: `Flag ${i + 1}`, type: "checkbox" })),
  ...Array.from({ length: 5 }, (_, i): Def => ({ name: `Note ${i + 1}`, type: "text" })),
  { name: "Link", type: "url" },
];

const topPos = await db
  .select({ p: pages.position })
  .from(pages)
  .where(and(eq(pages.ownerId, user.id), isNull(pages.teamspaceId), isNull(pages.parentId)))
  .orderBy(sql`${pages.position} collate "C" desc`)
  .limit(20);
const validLast = topPos.map((r) => r.p).find((k) => {
  try {
    generateKeyBetween(k, null);
    return true;
  } catch {
    return false;
  }
});
const [table] = await db
  .insert(pages)
  .values({ workspaceId: user.workspaceId, ownerId: user.id, title: TITLE, iconEmoji: "🧪", kind: "database", position: generateKeyBetween(validLast ?? null, null), createdBy: user.id })
  .returning({ id: pages.id });
const propKeys = generateNKeysBetween(null, null, defs.length);
const props = await db
  .insert(databaseProps)
  .values(defs.map((d, i) => ({ databasePageId: table.id, name: d.name, type: d.type as never, options: d.options ?? [], position: propKeys[i] })))
  .returning({ id: databaseProps.id, type: databaseProps.type, options: databaseProps.options });

const cell = (p: (typeof props)[number], i: number, j: number): unknown => {
  const n = (i * 31 + j * 17) % 1000;
  switch (p.type) {
    case "status": case "select": return p.options[n % p.options.length].id;
    case "multi_select": return [p.options[n % p.options.length].id, p.options[(n + 2) % p.options.length].id];
    case "person": return [people[n % people.length]];
    case "number": return n * 13 + j;
    case "date": return new Date(Date.UTC(2026, 0, 1) + ((n * 7 + j) % 730) * 86_400_000).toISOString().slice(0, 10);
    case "checkbox": return n % 2 === 0 || null;
    case "text": return `Note ${n} for row ${i}`;
    case "url": return `https://example.com/${n}`;
    default: return null;
  }
};

const t0 = Date.now();
const keys = generateNKeysBetween(null, null, ROWS);
for (let start = 0; start < ROWS; start += 1000) {
  const chunk = Array.from({ length: Math.min(1000, ROWS - start) }, (_, k) => start + k);
  await db.insert(pages).values(
    chunk.map((i) => ({
      workspaceId: user.workspaceId,
      ownerId: user.id,
      parentId: table.id,
      title: `Task ${i + 1}`,
      position: keys[i],
      rowNumber: i + 1,
      createdBy: user.id,
      props: Object.fromEntries(props.filter((p) => p.type !== "title").map((p, j) => [p.id, cell(p, i, j)]).filter(([, v]) => v !== null)),
    })),
  );
}
console.log(`Created "${TITLE}" (${table.id}): ${ROWS} rows × ${defs.length} properties in ${Date.now() - t0} ms`);
process.exit(0);

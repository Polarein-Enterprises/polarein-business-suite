/*
 * 7.6: the company list counts each company's active clients (run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-company.db.test.ts). Own workspace "ZZ client company", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { clientCompanies, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("company client counts", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { listClientCompanies } = load<typeof import("./client-company-actions")>("client-company-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ client company" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: string, company: string | null = null, removedAt: Date | null = null) =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: role as "member", clientCompanyId: company, removedAt }).returning().then((r) => r[0]);
    me = await person("owner", "owner");
    const [acme] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Acme" }).returning();
    const [empty] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Empty" }).returning();
    await person("c1", "guest", acme.id);
    await person("c2", "guest", acme.id);
    await person("gone", "guest", acme.id, new Date());
    const r = await listClientCompanies();
    assert.ok(r.ok);
    const n = Object.fromEntries(r.data.map((c) => [c.id, c.clients]));
    assert.equal(n[acme.id], 2);
    assert.equal(n[empty.id], 0);
  } finally {
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(clientCompanies).where(eq(clientCompanies.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});

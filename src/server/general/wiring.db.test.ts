/*
 * 7.8 phase 18b: the redirect rules the pages apply (setup from /login, welcome from Home, the tour step) and the refusal to
 * create a second organisation on a dedicated install. Runs on its own scratch database (pbs_78_wiretest, a schema-only copy
 * of DATABASE_URL, dropped afterwards), because "no workspace at all" can't be had on a shared one. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/wiring.db.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import postgres from "postgres";

const base = process.env.DATABASE_URL;
const skip = !base;
const NAME = "pbs_78_wiretest";
const url = skip ? "" : Object.assign(new URL(base), { pathname: `/${NAME}` }).toString();
let admin: ReturnType<typeof postgres>;

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith("@/") ? `${process.cwd()}/src/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/${m}`) as T;
let email: string | null = null;

before(async () => {
  if (skip) return;
  assert.ok(!base.includes(":5434"), "never against the live database");
  admin = postgres(base, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${NAME} with (force)`);
  await admin.unsafe(`create database ${NAME}`);
  execFileSync("sh", ["-c", 'pg_dump -s "$SRC" | psql -q -v ON_ERROR_STOP=1 "$DST"'], { env: { ...process.env, SRC: base, DST: url }, stdio: ["ignore", "ignore", "inherit"] });
  process.env.DATABASE_URL = url; // before anything loads src/server/db
  delete (globalThis as { sql?: unknown }).sql;
  process.env.APP_SECRET = "z".repeat(32);
  delete process.env.PBS_DEV_AUTOLOGIN;
  delete process.env.DEPLOYMENT;
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", { cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() });
  stub("next/navigation", { redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
  stub("next-intl/server", { getTranslations: async () => (key: string) => key, getRequestConfig: <T,>(fn: T) => fn });
});
after(async () => {
  if (skip) return;
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  await admin.unsafe(`drop database if exists ${NAME} with (force)`);
  await admin.end();
});

/** "REDIRECT /x" when the page redirected, else "page". */
const went = (p: Promise<unknown>) => p.then(() => "page", (e: Error) => e.message);

test("setup, welcome and tour redirects; no second organisation when dedicated", { skip, timeout: 180_000 }, async () => {
  const { db, schema } = load<typeof import("@/server/db")>("server/db/index.ts");
  const auth = load<typeof import("../auth")>("server/auth.ts");
  stub("@/server/auth", { ...auth, sessionEmail: async () => email });
  const Login = load<typeof import("@/app/login/page")>("app/login/page.tsx").default;
  const login = () => went(Login({ searchParams: Promise.resolve({}) }));

  // No workspace at all: the login page sends to /setup, even with a session left over (which would otherwise loop via "/").
  assert.equal(await login(), "REDIRECT /setup");
  email = "zz-owner@example.com";
  assert.equal(await login(), "REDIRECT /setup");
  email = null;

  const [ws] = await db.insert(schema.workspaces).values({ name: "ZZ wiring" }).returning();
  assert.equal(await login(), "page");
  const [second] = await db.insert(schema.workspaces).values({ name: "ZZ wiring B" }).returning();
  assert.equal(await login(), "page", "several workspaces: no branding, still no setup");

  const person = async (name: string, role: "owner" | "member" | "guest") =>
    (await db.insert(schema.users).values({ workspaceId: ws.id, email: `zz-${name}@example.com`, name: `ZZ ${name}`, role }).returning())[0];
  const owner = await person("owner", "owner");
  const [mem, old, guest] = [await person("mem", "member"), await person("old", "member"), await person("guest", "guest")];
  for (const u of [mem, guest]) await db.insert(schema.onboardingState).values({ userId: u.id });
  const { welcomeDue } = load<typeof import("./welcome")>("server/general/welcome.ts");
  assert.deepEqual([await welcomeDue(mem), await welcomeDue(old), await welcomeDue(guest), await welcomeDue(owner)], [true, false, false, false]);

  // Home and /welcome: every step leads one way only, so they can't send someone back and forth.
  const { eq } = await import("drizzle-orm");
  let me = mem;
  const session = load<typeof import("../session")>("server/session.ts");
  stub("@/server/session", { ...session, getCurrentUser: async () => me, getBaseUser: async () => me, getSignedInUser: async () => me });
  stub("./session", { ...session, getCurrentUser: async () => me, getBaseUser: async () => me, getSignedInUser: async () => me });
  const Home = load<typeof import("@/app/(app)/(home)/page")>("app/(app)/(home)/page.tsx").default;
  const Welcome = load<typeof import("@/app/welcome/page")>("app/welcome/page.tsx").default;
  for (const step of ["profile", "region", "teamspaces", "tour"]) {
    await db.update(schema.onboardingState).set({ currentStep: step }).where(eq(schema.onboardingState.userId, mem.id));
    const [home, welcome] = [await went(Home()), await went(Welcome())];
    assert.deepEqual([home, welcome], step === "tour" ? ["page", "REDIRECT /"] : ["REDIRECT /welcome", "page"], step);
  }
  me = old;
  assert.equal(await went(Home()), "page", "someone from before 7.8");

  // With no open teamspace to show, "region" moves straight to the tour.
  me = mem;
  await db.update(schema.onboardingState).set({ currentStep: "region" }).where(eq(schema.onboardingState.userId, mem.id));
  const W = load<typeof import("./welcome-actions")>("server/general/welcome-actions.ts");
  assert.deepEqual(await W.saveWelcomeStep("region", {}), { ok: true, data: { next: "tour" } });

  // Dedicated: refused on the server for someone who may otherwise create one.
  email = owner.email;
  const { organisationCreation } = load<typeof import("../org-security")>("server/org-security.ts");
  const { createWorkspace } = load<typeof import("../auth-actions")>("server/auth-actions.ts");
  assert.deepEqual(await organisationCreation(owner.email), { ok: true });
  process.env.DEPLOYMENT = "dedicated";
  try {
    const refused = { ok: false as const, error: "This server holds one organisation." };
    assert.deepEqual(await organisationCreation(owner.email), refused);
    stub("./auth", { ...auth, sessionEmail: async () => email });
    assert.deepEqual(await createWorkspace("ZZ another"), refused);
    assert.equal((await db.select().from(schema.workspaces)).length, 2);
  } finally {
    delete process.env.DEPLOYMENT;
  }
  assert.ok(second.id);
});

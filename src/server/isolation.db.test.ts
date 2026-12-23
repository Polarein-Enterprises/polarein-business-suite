/*
 * 7.8 GP-1: can someone in one organisation read or change anything belonging to another? By default nothing in the database separates them
 * (docs/general/DATABASE-SEPARATION.md), so this is the proof. Every entry point (test-support/isolation-cases.ts; completeness: isolation-coverage.test.ts)
 * is called as an owner of organisation A with organisation B's ids, once all B's and once per id swapped into an A call, both by
 * someone who is only in A and by someone who is in A and B with A active. After every call B's rows are compared, the answer is
 * searched for B's text and ids, and A's rows and documents for B's ids. The same call then runs inside a third organisation C to
 * show it is well formed. A change to B counts when the same call does it again to a second, untouched B. Run alone: pnpm exec tsx --env-file=.env --test src/server/isolation.db.test.ts
 * ISOLATION_REPORT=<file> writes what every call answered; ISOLATION_ONLY=<regex> runs some cases; ISOLATION_SHARD=i/n runs one
 * part (`off` skips the suite); PBS_RLS=1 runs it with the database separating organisations too. Parts need a database each: pnpm exec tsx --env-file=.env scripts/isolation-parallel.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ALL_CASES, ACTION_CASES, MCP_CASES, PAGE_CASES, ROUTE_CASES, V1_CASES, shardOf, type Case } from "./test-support/isolation-cases";
import { build, call, docs, docWrites, jar, req, root, setDocWrites, stubs, text } from "./test-support/isolation-call";
import { clearLimits, marker, parkJobs, purgeWorlds, seedWorld, snapshot, type Code, type Ids, type World } from "./test-support/isolation-world";
import { FOLDER, fakeDrive } from "./google/_fake-drive";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  // Some app modules keep a timer alive once imported; the verdict is in by now.
  setTimeout(() => process.exit(), 5000).unref();
});
const skip = !process.env.DATABASE_URL || process.env.ISOLATION_SHARD === "off";

/**
 * Leaks found by this suite and not yet fixed (each needs its own reviewed change). Only findings matching `is` are excused, so a
 * new kind of finding on the same entry point still fails; an entry that no longer reproduces fails until it is removed.
 */
const KNOWN_LEAKS: Record<string, { why: string; is: RegExp }> = {};

const SECRETS = ["linkToken", "formToken", "invitationToken", "webhookToken"];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

test("no organisation can read or change another's data", { skip, timeout: 3_600_000 }, async (t) => {
  for (const k of Object.keys(process.env)) if (/^(VAPID|NEXT_PUBLIC_VAPID|VEXA|NOTETAKER|GOOGLE|ANTHROPIC|SENTRY|NEXT_PUBLIC_SENTRY|RECKON|TRUST_PROXY|SMTP)/.test(k)) delete process.env[k];
  const uploads = mkdtempSync(path.join(tmpdir(), "pbs-iso-"));
  Object.assign(process.env, { APP_SECRET: "zz-isolation-test-secret-0123456789abcdef", APP_URL: "http://localhost:3100", UPLOAD_DIR: uploads, PBS_DEV_AUTOLOGIN: "1", NEXT_PUBLIC_COLLAB_URL: "ws://127.0.0.1:9", COLLAB_URL: "ws://127.0.0.1:9", COLLAB_PORT: "9" });
  // No outside call leaves this process: every fetch is answered by the in-memory Drive (which answers 400 to anything else).
  const drive = fakeDrive();
  for (const code of ["A", "B", "C"]) {
    drive.add({ id: `folder${code}001`, name: `${marker(code as Code)} google folder`, mimeType: FOLDER, acl: [`tok-${code}`] });
    drive.add({ id: `file${code}0001`, name: `${marker(code as Code)} google file`, parents: [`folder${code}001`], acl: [`tok-${code}`] });
  }
  globalThis.fetch = drive.fetch;
  Object.assign(process.env, { GOOGLE_CLIENT_ID: "zz-test-client", GOOGLE_CLIENT_SECRET: "zz-test-secret" });
  stubs();
  const { db } = req(`${root}/src/server/db/index.ts`) as typeof import("./db");

  const worlds: World[] = [];
  const made: string[] = [];
  const leaks = new Map<string, string[]>();
  const badControls: string[] = [];
  const report: Record<string, string[]> = {};
  const note = (key: string, line: string) => (report[key] ??= []).push(line);
  const only = process.env.ISOLATION_ONLY ? new RegExp(process.env.ISOLATION_ONLY) : null;
  let calls = 0;
  const skipped: string[] = [];
  try {
    // A run that was killed left its organisations behind; an hour is far longer than any run.
    const stale = (await db.$client`select id from workspaces where name like 'ZZ ZZQ_ org' and created_at < now() - interval '1 hour'`) as unknown as { id: string }[];
    await purgeWorlds(db, stale.map((w) => w.id));
    const dual = `zz-both-${Date.now()}@example.com`;
    for (const code of ["A", "B", "C"] as Code[]) worlds.push(await seedWorld(db, code, dual, uploads, made));
    const [A, B, C] = worlds;
    let bRows = await snapshot(db, B.o);
    const bIds = new Set(bRows.join("\n").match(UUID) ?? []);
    for (const v of Object.values(A.o)) assert.ok(!bIds.has(v), "A and B share an id");
    const bNeedles = [marker("B"), ...Object.values(B.emails).filter((e) => e !== dual), B.o.linkToken, B.o.formToken, B.o.invitationToken];
    // How often each id or text of B's appears in A's rows: counted, so what one case stored does not hide the next that stores it.
    const inA = (rows: string[]) => {
      const n = new Map<string, number>();
      for (const r of rows) if (!r.startsWith("api_call_log\t")) for (const x of [...(r.match(UUID) ?? []).filter((id) => bIds.has(id)), ...bNeedles.filter((v) => r.includes(v))]) n.set(x, (n.get(x) ?? 0) + 1);
      return n;
    };
    let aPlanted = inA(await snapshot(db, A.o));
    assert.deepEqual([...aPlanted.keys()], [], "A starts with nothing of B's");

    const session = (w: World, who: "owner" | "solo" | "guest") => {
      for (const k of Object.keys(jar)) delete jar[k];
      jar.pbs_ws = w.o.ws;
      process.env.PBS_DEV_USER_EMAIL = w.emails[who];
      setDocWrites([]);
      docs.clear(); // each call starts from what is stored, so one finding is not reported again by the next
    };
    // Between calls: forget this suite's own rate-limit windows and leave no queued work behind.
    const unlimit = async () => {
      const ids = worlds.map((w) => w.o.ws);
      await clearLimits(db, ids, worlds.flatMap((w) => Object.values(w.emails)));
      await parkJobs(db, ids);
    };

    /* 1. Attacks. */
    const cases = shardOf(Object.entries(ALL_CASES), process.env.ISOLATION_SHARD).filter(([k]) => !only || only.test(k));
    // Ids of B already reported as stored in A: later answers from A showing them are that same leak, not a new one.
    for (const who of ["solo", "owner"] as const) {
      for (const [key, cs] of cases) {
        if (who === "owner" && (cs.dualOk || cs.as)) continue;
        const ids = build(cs, () => B).used.filter((k) => k in B.o);
        const variants: [string, (k: string) => World][] = [["all B", () => B]];
        if (ids.length > 1) for (const one of ids) variants.push([`A with B's ${one}`, (k) => (k === one ? B : A)]);
        for (const [label, pick] of variants) {
          if (cs.link && ids.some((k) => SECRETS.includes(k) && pick(k) === B)) continue;
          session(A, cs.as ?? who);
          await unlimit();
          const { args } = build(cs, pick);
          const out = await call(key, args, A.o);
          if (!out) { skipped.push(key); break; }
          calls++;
          const found: string[] = [];
          const after = await snapshot(db, B.o);
          let wrote = after.join("\n") !== bRows.join("\n");
          if (wrote) {
            // A worker of another process on this database (a dev server, another test's sweep) can touch B's rows mid-call. A write
            // the call makes happens again against an untouched B; anything else does not.
            const again = await seedWorld(db, "B", dual, uploads, made);
            worlds.push(again);
            const before = await snapshot(db, again.o);
            const written_ = docWrites;
            session(A, cs.as ?? who);
            await unlimit();
            await call(key, build(cs, (k) => (pick(k) === B ? again : pick(k))).args, A.o);
            setDocWrites(written_);
            wrote = (await snapshot(db, again.o)).join("\n") !== before.join("\n");
            if (!wrote) {
              note(key, `${who} ${label}: B's rows changed once and not on repeat (another process)`);
              bRows = after;
            }
          }
          if (wrote) {
            const was = new Set(bRows), is = new Set(after);
            found.push(`changed B's rows: -${bRows.filter((r) => !is.has(r)).map((r) => r.slice(0, 160)).join(" | -")} +${after.filter((r) => !was.has(r)).map((r) => r.slice(0, 160)).join(" | +")}`);
            bRows = after;
            for (const id of after.join("\n").match(UUID) ?? []) bIds.add(id);
          }
          // What the caller typed may be echoed back; anything else of B's in the answer was read from B.
          const sent = `${text(args)} ${args.map((a) => (a instanceof FormData ? text([...a]) : "")).join(" ")}`;
          let answer = out.text;
          for (const v of new Set([...ids.map((k) => B.o[k]), B.emails.member, B.o.ws])) if (v && sent.includes(v)) answer = answer.split(v).join("«sent»");
          const read = [...new Set([...bNeedles.filter((n) => answer.includes(n)), ...(answer.match(UUID) ?? []).filter((id) => bIds.has(id) && !aPlanted.has(id))])];
          if (read.length) {
            const at = answer.indexOf(read[0]);
            found.push(`read B: ${read.slice(0, 4).join(", ")} in …${answer.slice(Math.max(0, at - 120), at + 120)}…`);
          }
          const aNow = inA(await snapshot(db, A.o));
          const planted = [...aNow].filter(([x, count]) => count > (aPlanted.get(x) ?? 0)).map(([x]) => x);
          if (planted.length && !cs.echoes) found.push(`stored B's ${planted.join(", ")} in A's rows`);
          aPlanted = aNow;
          const written = docWrites.filter((w) => bNeedles.some((n) => w.includes(n)) || (w.match(UUID) ?? []).some((id) => bIds.has(id)));
          if (written.length) found.push(`wrote a document with B's ids: ${written[0].slice(0, 200)}`);
          note(key, `${who} ${label}: ${out.ok ? "OK " : "no "} ${out.detail}`);
          if (/too many|rate limit/i.test(out.detail)) badControls.push(`${key} (${who}, ${label}): rate limited, proves nothing`);
          if (found.length) leaks.set(key, [...(leaks.get(key) ?? []), ...found.map((f) => `${who === "solo" ? "person only in A" : "person in A and B"}, ${label}: ${f}`)]);
        }
      }
    }

    /* 2. Controls: the same calls with an organisation's own ids must work. One that fails in C is tried once more in an untouched
     * organisation, since an earlier control may have deleted or changed what it needs. */
    let controls = 0;
    const control = async (w: World, key: string, cs: Case) => {
      session(w, cs.as ?? "owner");
      await unlimit();
      const out = await call(key, build(cs, () => w).args, w.o);
      if (out) note(key, `control: ${out.ok ? "OK " : "no "} ${out.detail}`);
      return out;
    };
    for (const [key, cs] of cases) {
      let out = await control(C, key, cs);
      if (!out) continue;
      controls++;
      if (out.ok || cs.noControl) continue;
      const fresh = await seedWorld(db, "C", `zz-both-c-${Date.now()}-${worlds.length}@example.com`, uploads, made);
      worlds.push(fresh);
      out = (await control(fresh, key, cs))!;
      if (!out.ok) badControls.push(`${key}: ${out.detail}`);
    }
    t.diagnostic(`${Object.keys(ALL_CASES).length} cases (${Object.keys(ACTION_CASES).length} actions, ${Object.keys(ROUTE_CASES).length} routes, ${Object.keys(V1_CASES).length} v1, ${Object.keys(MCP_CASES).length} MCP tools, ${Object.keys(PAGE_CASES).length} pages); ${calls} attacking calls, ${controls} controls, ${Object.values(ALL_CASES).filter((c) => c.noControl).length} without a control`);
    if (skipped.length) t.diagnostic(`not on this branch yet: ${[...new Set(skipped)].join(", ")}`);
  } finally {
    if (process.env.ISOLATION_REPORT) writeFileSync(process.env.ISOLATION_REPORT, JSON.stringify({ leaks: Object.fromEntries(leaks), badControls, report }, null, 1));
    await purgeWorlds(db, made, worlds.map((w) => w.o.clientId));
    rmSync(uploads, { recursive: true, force: true });
  }

  const fresh: Record<string, string[]> = {};
  for (const [key, found] of leaks) {
    const rest = found.filter((f) => !KNOWN_LEAKS[key]?.is.test(f));
    if (rest.length) fresh[key] = rest;
  }
  const ran = Object.entries(KNOWN_LEAKS).filter(([k]) => shardOf(Object.keys(ALL_CASES), process.env.ISOLATION_SHARD).includes(k) && (!only || only.test(k)));
  for (const [key, known] of ran) await t.test(`KNOWN LEAK ${key}: ${known.why}`, { todo: true }, () => assert.fail((leaks.get(key) ?? []).join("\n")));
  assert.deepEqual(fresh, {}, "one organisation reached another");
  assert.deepEqual(ran.map(([k]) => k).filter((k) => !leaks.has(k)), [], "fixed: remove from KNOWN_LEAKS");
  assert.deepEqual(badControls, [], "calls that fail with their own ids, so their refusal of B's ids proves nothing");
});

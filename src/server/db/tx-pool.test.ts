/*
 * 7.2 audit, finding 1. Inside a transaction `db` is that transaction (src/server/db/index.ts), so nothing there can wait
 * for a second connection.
 * The first test reads the source; the second runs more transactions than the pool has connections, each asking `db`.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

test("nothing inside a transaction starts a second one from the pool", () => {
  const root = resolve(import.meta.dirname, "../../..");
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(`${root}/tsconfig.json`, ts.sys.readFile).config, ts.sys, root);
  const mine = (f: string) => /\/(src|server)\//.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes("node_modules");
  const program = ts.createProgram(config.fileNames.filter((f) => mine(f) && !f.endsWith(".tsx")), config.options);
  const checker = program.getTypeChecker();
  const target = (node: ts.Node) => {
    let s = checker.getSymbolAtLocation(node);
    if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    return s;
  };
  const dbFile = `${root}/src/server/db/index.ts`;
  const isDb = (n: ts.Node) => ts.isIdentifier(n) && n.text === "db" && target(n)?.declarations?.[0]?.getSourceFile().fileName === dbFile;
  // What a function body reaches: `db.transaction`, or other functions.
  const bodyOf = (s: ts.Symbol | undefined): ts.Node | undefined => {
    const d = s?.valueDeclaration;
    if (!d || !mine(d.getSourceFile().fileName)) return;
    if (ts.isFunctionDeclaration(d)) return d.body;
    if (ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) return d.initializer.body;
  };
  const seen = new Map<ts.Node, string | null>();
  /** The way from `body` to db.transaction, or null. */
  const reaches = (body: ts.Node): string | null => {
    const known = seen.get(body);
    if (known !== undefined) return known;
    seen.set(body, null);
    let found: string | null = null;
    const visit = (n: ts.Node) => {
      if (found) return;
      // `x = db` as a default, or `crossOrg(tx, ...)`, hand the executor on; only a real use of `db` counts.
      if (ts.isPropertyAccessExpression(n) && n.name.text === "transaction" && isDb(n.expression)) return void (found = "db.transaction");
      if (ts.isCallExpression(n) && n.expression.getText() === "afterCommit") return; // runs once the transaction is over
      if (ts.isCallExpression(n)) {
        const next = bodyOf(target(ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression));
        const path = next && reaches(next);
        if (path) return void (found = `${n.expression.getText()} > ${path}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    seen.set(body, found);
    return found;
  };
  const bad: string[] = [];
  const check = (body: ts.Node) => {
    const path = reaches(body);
    const sf = body.getSourceFile();
    if (path) bad.push(`${sf.fileName.slice(root.length + 1)}:${sf.getLineAndCharacterOfPosition(body.getStart()).line + 1} ${path}`);
  };
  for (const sf of program.getSourceFiles().filter((f) => mine(f.fileName))) {
    const walk = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "transaction") {
        const cb = n.arguments[0];
        if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) check(cb.body);
      }
      if ((ts.isFunctionDeclaration(n) || ts.isArrowFunction(n)) && n.body && n.parameters.some((p) => p.name.getText() === "tx" && !p.initializer)) check(n.body);
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  assert.deepEqual([...new Set(bad)].sort(), []);
});

test("more transactions than connections, each asking db, all finish", { timeout: 60_000 }, async () => {
  const { db } = await import(".");
  const { sql } = await import("drizzle-orm");
  const all = Array.from({ length: 30 }, () =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select pg_sleep(0.05)`);
      await db.execute(sql`select 1`);
    }),
  );
  const out = await Promise.race([Promise.all(all).then(() => "done"), new Promise((r) => setTimeout(r, 20_000, "stuck"))]);
  assert.equal(out, "done");
});

test("inside a transaction every db query, however deep, runs on the transaction", async () => {
  const { db, afterCommit } = await import(".");
  const { sql } = await import("drizzle-orm");
  const pid = async () => [...(await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`))][0].pid;
  const order: string[] = [];
  await db.transaction(async (tx) => {
    const own = [...(await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`))][0].pid;
    assert.equal(await pid(), own);
    assert.equal([...(await db.$client<{ pid: number }[]>`select pg_backend_pid() as pid`)][0].pid, own);
    await db.transaction(async () => assert.equal(await pid(), own)); // a savepoint, not a second connection
    await afterCommit(async () => void order.push("after"));
    order.push("inside");
  });
  assert.deepEqual(order, ["inside", "after"]);
});

test("a nested transaction rolls back alone, siblings in Promise.all keep their writes, and only successful blocks run afterCommit", { timeout: 60_000 }, async () => {
  const { db, afterCommit } = await import(".");
  const { sql } = await import("drizzle-orm");
  await db.execute(sql`create table if not exists zz_nest (n int)`);
  await db.execute(sql`truncate zz_nest`);
  const put = (n: number) => db.execute(sql`insert into zz_nest values (${n})`);
  const ran: number[] = [];
  await db.transaction(async () => {
    await put(0);
    await db
      .transaction(async () => {
        await put(100);
        await afterCommit(async () => void ran.push(100));
        await db.execute(sql`select 1 / 0`); // a deep query that fails, caught around the block
      })
      .catch(() => {});
    await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        db
          .transaction(async () => {
            await put(n);
            await afterCommit(async () => void ran.push(n));
            if (n === 3) throw new Error("this one");
          })
          .catch(() => {}),
      ),
    );
    await assert.rejects(db.transaction(async () => {}, { isolationLevel: "serializable" }), /isolation level/);
  });
  const kept = [...(await db.execute<{ n: number }>(sql`select n from zz_nest order by n`))].map((r) => r.n);
  assert.deepEqual(kept, [0, 1, 2, 4, 5, 6]);
  assert.deepEqual(ran, [1, 2, 4, 5, 6]);
  await db.execute(sql`drop table zz_nest`);
});

test("one organisation's waiting writers leave places for another's", { timeout: 60_000 }, async () => {
  const { db } = await import(".");
  const { sql } = await import("drizzle-orm");
  const { withWorkspace } = await import("./tenant");
  const [a, b] = ["00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b"];
  const busy = Array.from({ length: 12 }, () => withWorkspace(a, () => db.transaction((tx) => tx.execute(sql`select pg_sleep(0.5)`))));
  await new Promise((r) => setTimeout(r, 100));
  const t = Date.now();
  await withWorkspace(b, () => db.transaction((tx) => tx.execute(sql`select 1`)));
  assert.ok(Date.now() - t < 300, `waited ${Date.now() - t} ms`);
  await Promise.all(busy);
  await db.$client.end();
});

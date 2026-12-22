import assert from "node:assert/strict";
import { test } from "node:test";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { exportedTables, MANIFEST, purgeOrder, ruleFor, schemaTables, scopeWhere, scrub, SECRET_NAME, userColumns } from "./manifest";

const tables = schemaTables();
const columns = (t: string) => new Map(tables.get(t)!.columns.map((c) => [c.name, c]));
const fks = (t: string) =>
  tables.get(t)!.foreignKeys.map((fk) => ({ cols: fk.reference().columns.map((c) => c.name), to: getTableName(fk.reference().foreignTable), onDelete: fk.onDelete }));

test("every table in schema.ts is classified exactly once", () => {
  assert.deepEqual(MANIFEST.map((r) => r.table).sort(), [...tables.keys()].sort());
});

test("every secret-looking column is declared", () => {
  const missing = [...tables.keys()].flatMap((t) =>
    [...columns(t).keys()].filter((c) => SECRET_NAME.test(c) && !ruleFor(t).secret?.[c] && !ruleFor(t).drop?.[c] && !ruleFor(t).plain?.includes(c)).map((c) => `${t}.${c}`),
  );
  assert.deepEqual(missing, []);
  for (const name of ["access_token", "api_key", "password_hash", "client_secret", "refresh_sealed"]) assert.match(name, SECRET_NAME);
});

test("listed columns exist, and omitted NOT NULL ones are regenerated", () => {
  for (const r of MANIFEST) {
    const cols = columns(r.table);
    const listed = [...Object.keys({ ...r.secret, ...r.drop, ...r.redact }), ...(r.plain ?? []), ...(r.defer ?? []), ...(r.regenerate ?? []), ...(r.userArrays ?? []), ...(r.userJson ?? [])];
    for (const c of listed) assert.ok(cols.has(c), `${r.table}.${c} is not a column`);
    if (r.excluded) continue;
    for (const c of Object.keys({ ...r.secret, ...r.drop })) {
      const col = cols.get(c)!;
      if (col.notNull && !col.hasDefault) assert.ok(r.regenerate?.includes(c), `${r.table}.${c} is NOT NULL: list it in regenerate`);
    }
  }
});

test("user-id-looking columns without a foreign key are declared", () => {
  for (const t of tables.keys()) {
    if (ruleFor(t).excluded) continue;
    for (const c of columns(t).keys()) if (/(user_ids?|editor_ids?|attendee_ids|_by)$|^by$/.test(c)) assert.ok(userColumns(t).includes(c), `${t}.${c}`);
  }
});

test("restore order respects every foreign key (purge is the reverse)", () => {
  const at = new Map(MANIFEST.map((r, i) => [r.table, i]));
  MANIFEST.forEach((r, i) => {
    for (const fk of fks(r.table)) {
      const where = `${r.table}(${fk.cols}) -> ${fk.to}`;
      // A global row that points into a workspace must not block a purge.
      if (r.scope === "global") {
        if (ruleFor(fk.to).scope !== "global") assert.ok(fk.onDelete === "set null" || fk.onDelete === "cascade", where);
        continue;
      }
      if (fk.cols.some((c) => r.defer?.includes(c))) {
        for (const c of fk.cols) assert.equal(columns(r.table).get(c)!.notNull, false, `${where}: deferred columns must be nullable`);
        continue;
      }
      // A global table is never restored: only a table that is never restored either may point at one.
      if (ruleFor(fk.to).scope === "global") {
        assert.ok(r.excluded, where);
        continue;
      }
      assert.ok(at.get(fk.to)! < i, where);
      // An exported row may not point at a table that is left out, unless that column is left out too.
      if (!r.excluded && ruleFor(fk.to).excluded) assert.ok(fk.cols.every((c) => r.drop?.[c]), `${where}: add to drop`);
    }
  });
  assert.equal(purgeOrder().at(-1)!.table, "workspaces");
});

test("each scope leads to a workspace through a NOT NULL foreign key", () => {
  for (const r of MANIFEST) {
    if (r.scope === "global") continue;
    const col = columns(r.table).get(r.scope.column);
    assert.ok(col, `${r.table}.${r.scope.column}`);
    assert.ok(col.notNull || r.table === "workspaces", `${r.table}.${r.scope.column} is nullable`);
    if ("parent" in r.scope) {
      const { column, parent } = r.scope;
      assert.ok(fks(r.table).some((f) => f.to === parent && f.cols[0] === column), `${r.table}.${column} -> ${parent}`);
    } else if (r.table !== "workspaces") assert.equal(r.scope.column, "workspace_id");
    scopeWhere(r.table, "w");
  }
  assert.equal(
    new PgDialect().sqlToQuery(scopeWhere("proof_versions", "w")).sql,
    `"asset_id" in (select id from "proof_assets" where "workspace_id" = $1)`,
  );
  // Workspace-owned data may not be filed as global, which would skip both export and purge.
  for (const r of MANIFEST) if (r.scope === "global") assert.ok(!columns(r.table).has("workspace_id") || r.table === "setup_state", r.table);
});

test("scrub removes secrets, dropped links and the SMTP password, without touching the input", () => {
  const settings = { email: { mode: "smtp", smtp: { host: "h", pass: "sealed" } } };
  const ws = scrub("workspaces", { id: "1", settings });
  assert.deepEqual(ws.settings, { email: { mode: "smtp", smtp: { host: "h" } } });
  assert.equal(settings.email.smtp.pass, "sealed");
  assert.deepEqual(scrub("workspaces", { id: "1", settings: {} }), { id: "1", settings: {} });
  assert.deepEqual(scrub("share_links", { id: "1", token: "t" }), { id: "1" });
  assert.deepEqual(scrub("api_call_log", { id: "1", token_id: "t", grant_id: "g" }), { id: "1" });
  assert.throws(() => scrub("sessions", {}));
  assert.throws(() => scrub("nope", {}));
  assert.ok(exportedTables().every((r) => !r.excluded));
});

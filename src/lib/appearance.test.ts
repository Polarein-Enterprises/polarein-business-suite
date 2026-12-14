import assert from "node:assert/strict";
import { test } from "node:test";
import { FAMILIES, parseSettingsJson, readSettings, sanitizeFamily, toCssText, toCssVars } from "./appearance";

test("defaults: Switzer at 14px, no section variables", () => {
  assert.deepEqual(toCssVars({}), { "--font-global": FAMILIES.switzer.stack, "--fs-global": "14px" });
});

test("sections only set their own variables", () => {
  const v = toCssVars({ "global.fontFamily": "serif", "global.fontSize": 16, "sidebar.fontFamily": "mono", "sidebar.fontSize": 13, "editor.fontSize": 18, "editor.lineHeight": 1.8 });
  assert.equal(v["--font-global"], FAMILIES.serif.stack);
  assert.equal(v["--fs-global"], "16px");
  assert.equal(v["--font-sidebar"], FAMILIES.mono.stack);
  assert.equal(v["--fs-sidebar"], "13px");
  assert.equal(v["--fs-editor"], "18px");
  assert.equal(v["--lh-editor"], "1.8");
  assert.equal(v["--font-editor"], undefined);
  assert.equal(v["--fs-tables"], undefined);
});

test("stored values are clamped and sanitised, junk dropped", () => {
  const s = readSettings({ "global.fontSize": 99, "ui.fontSize": 3.4, "editor.lineHeight": 9, "code.fontFamily": "Fira Code; } body { color: red", nope: 1, "tables.fontSize": "15" });
  assert.deepEqual(s, { "global.fontSize": 20, "ui.fontSize": 12, "editor.lineHeight": 2.4, "code.fontFamily": "Fira Code body color red" });
  assert.deepEqual(readSettings(null), {});
  assert.deepEqual(readSettings(["x"]), {});
  // Defaults are not kept as "modified".
  assert.deepEqual(readSettings({ "global.fontFamily": "switzer", "global.fontSize": 14 }), {});
});

test("custom families keep only letters, digits, spaces, hyphens, commas and paired quotes", () => {
  assert.equal(sanitizeFamily(`"Fira Code", Menlo, monospace`), `"Fira Code", Menlo, monospace`);
  assert.equal(sanitizeFamily(`</style><script>`), "stylescript");
  assert.equal(sanitizeFamily(`"Unclosed, serif`), "Unclosed, serif");
  assert.equal(sanitizeFamily(`url(x)`), "urlx");
  assert.equal(sanitizeFamily(";{}"), "");
  // The CSS text can't escape its rule.
  const css = toCssText(toCssVars(readSettings({ "ui.fontFamily": "a;}</style>" })));
  assert.ok(!/[;{}<>]/.test(css.replace(/^:root\{|\}$/g, "").replace(/;$/gm, "")), css);
});

test("the JSON editor is strict", () => {
  assert.deepEqual(parseSettingsJson(`{"global.fontSize": 16, "global.fontFamily": "switzer"}`), { ok: true, settings: { "global.fontSize": 16 } });
  assert.deepEqual(parseSettingsJson(""), { ok: true, settings: {} });
  const bad = parseSettingsJson(`{"global.fontSize": 40, "sidebar.fontFamily": "x;y", "foo": 1}`);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.ok(bad.errors.some((e) => e.includes("global.fontSize")));
    assert.ok(bad.errors.some((e) => e.includes("sidebar.fontFamily")));
    assert.ok(bad.errors.some((e) => e.includes("foo")));
  }
  assert.equal(parseSettingsJson("{nope").ok, false);
});

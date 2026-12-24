import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, FAMILIES, parseSettingsJson, readSettings, readWorkspaceSettings, resolveSettings, sanitizeFamily, settingsSchema, toCssText, toCssVars, toDataAttrs } from "./appearance";
import { workspaceSettingsSchema } from "./workspace-settings";

test("defaults: system font at 14px, no section variables", () => {
  assert.deepEqual(toCssVars({}), { "--font-global": FAMILIES.system.stack, "--fs-global": "14px" });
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
  assert.deepEqual(readSettings({ "global.fontFamily": "system", "global.fontSize": 14 }), {});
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
  assert.deepEqual(parseSettingsJson(`{"global.fontSize": 16, "global.fontFamily": "system"}`), { ok: true, settings: { "global.fontSize": 16 } });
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

test("resolution: person > workspace > built-in", () => {
  const ws = { "ui.density": "comfortable", "ui.theme": "paper", "tables.currency": "USD", email: { mode: "smtp" } };
  assert.equal(resolveSettings(DEFAULTS, ws, {})["ui.density"], "comfortable");
  assert.equal(resolveSettings(DEFAULTS, ws, { "ui.density": "compact" })["ui.density"], "compact");
  // A person can pick the built-in value over the workspace default.
  assert.equal(resolveSettings(DEFAULTS, ws, { "ui.density": "default" })["ui.density"], "default");
  assert.equal(resolveSettings(DEFAULTS, null, null)["ui.density"], "default");
  assert.equal(resolveSettings(DEFAULTS, ws, null)["tables.currency"], "USD");
  // Fonts and notifications aren't workspace defaults; "email" isn't a setting.
  assert.equal(resolveSettings(DEFAULTS, { "global.fontSize": 18, "notifications.toasts": false }, null)["global.fontSize"], 14);
  // Pre-15 Dec themes map onto the new ones: paper → light, graphite → dark.
  assert.deepEqual(readWorkspaceSettings(ws), { "ui.density": "comfortable", "ui.theme": "light", "tables.currency": "USD" });
  assert.equal(readSettings({ "ui.theme": "graphite" })["ui.theme"], "dark");
  // Stored against what they inherit, so the built-in value survives as an override.
  const inherited = resolveSettings(DEFAULTS, ws, null);
  assert.deepEqual(readSettings({ "ui.density": "default", "ui.theme": "paper" }, inherited), { "ui.density": "default" });
});

test("strict schemas reject unknown keys and bad values", () => {
  assert.equal(settingsSchema.safeParse({ "ui.density": "comfortable", "ui.sidebarWidth": 300 }).success, true);
  assert.equal(settingsSchema.safeParse({ "ui.density": "huge" }).success, false);
  assert.equal(settingsSchema.safeParse({ "ui.nope": 1 }).success, false);
  assert.equal(settingsSchema.safeParse({ "workspace.timezone": "Asia/Kolkata" }).success, false); // workspace only
  assert.equal(workspaceSettingsSchema.safeParse({ "ui.density": "compact", "workspace.timezone": "Asia/Kolkata", "workspace.embedHosts": "figma.com, loom.com" }).success, true);
  assert.equal(workspaceSettingsSchema.safeParse({ "global.fontSize": 16 }).success, false); // fonts are per person
  assert.equal(workspaceSettingsSchema.safeParse({ email: {} }).success, false);
  assert.equal(workspaceSettingsSchema.safeParse({ "workspace.timezone": "Mars/Olympus" }).success, false);
  assert.equal(workspaceSettingsSchema.safeParse({ "workspace.embedHosts": "<script>" }).success, false);
  assert.equal(parseSettingsJson(`{"ui.accent": "red"}`).ok, false);
});

test("lenient read clamps and drops", () => {
  assert.deepEqual(readSettings({ "ui.sidebarWidth": 9999, "ui.theme": "neon", "ui.motion": "off" }), { "ui.sidebarWidth": 400, "ui.motion": "off" });
  assert.deepEqual(readWorkspaceSettings({ "workspace.historyDays": -5, "workspace.timezone": "Nope/Nope", "workspace.embedHosts": "a.com" }), { "workspace.embedHosts": "a.com" });
  assert.deepEqual(readWorkspaceSettings({ "workspace.historyDays": 30.4 }), { "workspace.historyDays": 30 });
});

test("tokens: data attributes always set, variables only when changed", () => {
  assert.deepEqual(toDataAttrs({}), { "data-theme": "system", "data-density": "default", "data-dividers": "hairline", "data-hairline": "default", "data-contrast": "normal", "data-accent": "blue", "data-icon-size": "default", "data-motion": "full" });
  assert.equal(toDataAttrs(resolveSettings(DEFAULTS, { "ui.density": "comfortable" }, null))["data-density"], "comfortable");
  assert.equal(toDataAttrs({ "ui.theme": "x\"><script>" })["data-theme"], "system");
  const v = toCssVars(resolveSettings(DEFAULTS, { "ui.iconStroke": "2", "ui.sidebarWidth": 280 }, null));
  assert.equal(v["--icon-stroke"], "2");
  assert.equal(v["--sidebar-w"], "280px");
  assert.equal(toCssVars(resolveSettings(DEFAULTS, null, null))["--icon-stroke"], undefined);
});

test("every page font is a family id too, and custom stacks still work", () => {
  assert.ok(settingsSchema.safeParse({ "global.fontFamily": "lora" }).success);
  assert.equal(toCssVars({ "global.fontFamily": "lora" })["--font-global"], FAMILIES.lora.stack);
  assert.match(FAMILIES.lora.stack, /^var\(--font-pf-lora\), /);
  assert.equal(toCssVars({ "global.fontFamily": "Fira Code, monospace" })["--font-global"], "Fira Code, monospace");
});

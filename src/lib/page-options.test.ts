import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_OPTION_DEFAULTS, pageDefaultsFromSettings, patchPageOptions, readPageOptions, resolvePageOptions } from "./page-options";

test("built-in defaults when nothing is set", () => {
  assert.deepEqual(resolvePageOptions(null, {}), PAGE_OPTION_DEFAULTS);
  assert.deepEqual(resolvePageOptions({}, pageDefaultsFromSettings(null)), PAGE_OPTION_DEFAULTS);
});

test("the person's default wins over the built-in one, the page's own option over both", () => {
  const settings = { "pages.fontStyle": "serif", "pages.width": "wide", "pages.showBacklinks": false, "global.fontSize": 16 };
  const defaults = pageDefaultsFromSettings(settings);
  const r = resolvePageOptions({}, defaults);
  assert.equal(r.font, "serif");
  assert.equal(r.width, "wide");
  assert.equal(r.showBacklinks, false);
  assert.equal(r.smallText, false);
  const page = resolvePageOptions({ font: "mono", width: "default", locked: true }, defaults);
  assert.equal(page.font, "mono");
  assert.equal(page.width, "default");
  assert.equal(page.locked, true);
  assert.equal(page.showBacklinks, false);
});

test("junk in stored values is ignored", () => {
  assert.deepEqual(readPageOptions({ font: "comic", smallText: "yes", width: "huge", nope: 1 }), {});
  assert.deepEqual(readPageOptions([true]), {});
  assert.deepEqual(pageDefaultsFromSettings({ "pages.fontStyle": 3, "pages.smallText": true }), { smallText: true });
  // Lock can't be defaulted from Settings.
  assert.equal(resolvePageOptions({}, pageDefaultsFromSettings({ "pages.locked": true })).locked, false);
});

test("patches set keys, null clears them, undefined leaves them", () => {
  assert.deepEqual(patchPageOptions({ font: "serif", smallText: true }, { font: null, width: "full", smallText: undefined }), { smallText: true, width: "full" });
  assert.deepEqual(patchPageOptions(null, { locked: true }), { locked: true });
});

test("Settings keeps page defaults and drops the ones equal to the built-in default", async () => {
  const { readSettings, parseSettingsJson } = await import("./appearance");
  assert.deepEqual(readSettings({ "pages.fontStyle": "serif", "pages.smallText": false, "pages.width": "huge", "pages.showComments": false }), { "pages.fontStyle": "serif", "pages.showComments": false });
  assert.equal(parseSettingsJson(`{"pages.fontStyle": "comic"}`).ok, false);
});

test("old fullWidth reads as width, on pages and in settings", async () => {
  assert.deepEqual(readPageOptions({ fullWidth: true }), { width: "full" });
  assert.deepEqual(readPageOptions({ fullWidth: false }), { width: "default" });
  assert.deepEqual(readPageOptions({ fullWidth: true, width: "wide" }), { width: "wide" });
  // A patch on a page that still has the old flag stores only width.
  assert.deepEqual(patchPageOptions({ fullWidth: true }, { width: "wide" }), { width: "wide" });
  assert.equal(resolvePageOptions({}, pageDefaultsFromSettings({ "pages.fullWidth": true })).width, "full");
  const { readSettings } = await import("./appearance");
  assert.deepEqual(readSettings({ "pages.fullWidth": true }), { "pages.width": "full" });
});

test("page > person > workspace > built-in", () => {
  const ws = { "pages.width": "wide", "pages.smallText": true, "pages.fontStyle": "serif", email: { mode: "off" } };
  const person = { "pages.fontStyle": "mono" };
  const d = pageDefaultsFromSettings(person, ws);
  assert.deepEqual(resolvePageOptions({}, d), { ...PAGE_OPTION_DEFAULTS, width: "wide", smallText: true, font: "mono" });
  assert.equal(resolvePageOptions({ width: "full" }, d).width, "full");
  assert.deepEqual(resolvePageOptions({}, pageDefaultsFromSettings(null, null)), PAGE_OPTION_DEFAULTS);
});

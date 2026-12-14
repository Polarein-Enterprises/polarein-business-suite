import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_OPTION_DEFAULTS, pageDefaultsFromSettings, patchPageOptions, readPageOptions, resolvePageOptions } from "./page-options";

test("built-in defaults when nothing is set", () => {
  assert.deepEqual(resolvePageOptions(null, {}), PAGE_OPTION_DEFAULTS);
  assert.deepEqual(resolvePageOptions({}, pageDefaultsFromSettings(null)), PAGE_OPTION_DEFAULTS);
});

test("the person's default wins over the built-in one, the page's own option over both", () => {
  const settings = { "pages.fontStyle": "serif", "pages.fullWidth": true, "pages.showBacklinks": false, "global.fontSize": 16 };
  const defaults = pageDefaultsFromSettings(settings);
  const r = resolvePageOptions({}, defaults);
  assert.equal(r.font, "serif");
  assert.equal(r.fullWidth, true);
  assert.equal(r.showBacklinks, false);
  assert.equal(r.smallText, false);
  const page = resolvePageOptions({ font: "mono", fullWidth: false, locked: true }, defaults);
  assert.equal(page.font, "mono");
  assert.equal(page.fullWidth, false);
  assert.equal(page.locked, true);
  assert.equal(page.showBacklinks, false);
});

test("junk in stored values is ignored", () => {
  assert.deepEqual(readPageOptions({ font: "comic", smallText: "yes", fullWidth: true, nope: 1 }), { fullWidth: true });
  assert.deepEqual(readPageOptions([true]), {});
  assert.deepEqual(pageDefaultsFromSettings({ "pages.fontStyle": 3, "pages.smallText": true }), { smallText: true });
  // Lock can't be defaulted from Settings.
  assert.equal(resolvePageOptions({}, pageDefaultsFromSettings({ "pages.locked": true })).locked, false);
});

test("patches set keys, null clears them, undefined leaves them", () => {
  assert.deepEqual(patchPageOptions({ font: "serif", smallText: true }, { font: null, fullWidth: true, smallText: undefined }), { smallText: true, fullWidth: true });
  assert.deepEqual(patchPageOptions(null, { locked: true }), { locked: true });
});

test("Settings keeps page defaults and drops the ones equal to the built-in default", async () => {
  const { readSettings, parseSettingsJson } = await import("./appearance");
  assert.deepEqual(readSettings({ "pages.fontStyle": "serif", "pages.smallText": false, "pages.fullWidth": "yes", "pages.showComments": false }), { "pages.fontStyle": "serif", "pages.showComments": false });
  assert.equal(parseSettingsJson(`{"pages.fontStyle": "comic"}`).ok, false);
});

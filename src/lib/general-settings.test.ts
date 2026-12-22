import assert from "node:assert/strict";
import { test } from "node:test";
import { canSetGeneralSetting, GENERAL_DEFAULTS, generalSettingsSchema, PERSON_GENERAL_KEYS, readGeneralSettings, WORKSPACE_GENERAL_KEYS } from "./general-settings";
import { MAX_UPLOAD_BYTES } from "./files";

test("nothing stored is today: 25 MB, Trash never emptied, no Google domain", () => {
  const s = readGeneralSettings({});
  assert.deepEqual(s, GENERAL_DEFAULTS);
  assert.equal(s["workspace.maxUploadMb"] * 1024 * 1024, MAX_UPLOAD_BYTES);
  assert.equal(s["workspace.trashDays"], 0);
  assert.equal(s["workspace.googleDomain"], "");
});

test("malformed and old stored values fall back, never throw", () => {
  for (const raw of [null, undefined, 3, "x", [], { email: {}, "tables.currency": "INR" }]) assert.deepEqual(readGeneralSettings(raw), GENERAL_DEFAULTS);
  const bad = { "workspace.language": "English!", "workspace.languagesOff": "hi", "workspace.googleDomain": "no dot", "workspace.trashDays": 1, "workspace.maxUploadMb": "50", "invites.expiryDays": 15, "invites.teamspaceIds": ["x"], "welcome.enabled": "no", "login.message": "a".repeat(281), "support.contact": {}, "general.language": null, "general.hideTips": 1 };
  assert.deepEqual(readGeneralSettings(bad), GENERAL_DEFAULTS);
  assert.equal(readGeneralSettings({ "workspace.maxUploadMb": 500, "welcome.enabled": false })["welcome.enabled"], false);
  const a = readGeneralSettings({});
  a["invites.teamspaceIds"].push("x");
  assert.deepEqual(GENERAL_DEFAULTS["invites.teamspaceIds"], []);
});

test("input is strict and cleaned", () => {
  assert.equal(generalSettingsSchema.parse({ "workspace.googleDomain": " @Example.COM " })["workspace.googleDomain"], "example.com");
  assert.deepEqual(generalSettingsSchema.parse({}), {});
  for (const bad of [{ nope: 1 }, { "workspace.maxUploadMb": 101 }, { "workspace.maxUploadMb": 0 }, { "invites.teamspaceIds": Array(21).fill("028862af-2e4f-4794-9d59-7a6602acb308") }]) assert.equal(generalSettingsSchema.safeParse(bad).success, false);
});

test("who may set what", () => {
  for (const k of WORKSPACE_GENERAL_KEYS) assert.deepEqual((["owner", "admin", "member", "guest"] as const).map((r) => canSetGeneralSetting(r, k)), [true, true, false, false], k);
  assert.deepEqual(PERSON_GENERAL_KEYS.map((k) => canSetGeneralSetting("member", k)), [true, true]);
  assert.deepEqual(PERSON_GENERAL_KEYS.map((k) => canSetGeneralSetting("guest", k)), [true, false]);
});

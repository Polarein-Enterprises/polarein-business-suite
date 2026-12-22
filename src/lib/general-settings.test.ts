import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS } from "./appearance";
import { builtinChoicesToKeep, FORMAT_KEYS, canSetGeneralSetting, GENERAL_DEFAULTS, generalSettingsSchema, PERSON_GENERAL_KEYS, readGeneralSettings, WORKSPACE_GENERAL_KEYS } from "./general-settings";

test("nothing stored is today: Trash never emptied, no Google domain", () => {
  const s = readGeneralSettings({});
  assert.deepEqual(s, GENERAL_DEFAULTS);
  assert.equal(s["workspace.trashDays"], 0);
  assert.equal(s["workspace.googleDomain"], "");
});

test("malformed and old stored values fall back, never throw", () => {
  for (const raw of [null, undefined, 3, "x", [], { email: {}, "tables.currency": "INR" }]) assert.deepEqual(readGeneralSettings(raw), GENERAL_DEFAULTS);
  const bad = { "workspace.language": "English!", "workspace.languagesOff": "hi", "workspace.trashDays": 1, "invites.expiryDays": 15, "invites.teamspaceIds": ["x"], "welcome.enabled": "no", "login.message": "a".repeat(281), "support.contact": {}, "general.language": null, "general.hideTips": 1 };
  assert.deepEqual(readGeneralSettings(bad), GENERAL_DEFAULTS);
  assert.equal(readGeneralSettings({ "workspace.googleDomain": "no dot" })["workspace.googleDomain"], "no dot"); // allows nobody, never "no limit"
  assert.equal(readGeneralSettings({ "welcome.enabled": false })["welcome.enabled"], false);
  const a = readGeneralSettings({});
  a["invites.teamspaceIds"].push("x");
  assert.deepEqual(GENERAL_DEFAULTS["invites.teamspaceIds"], []);
});

test("input is strict and cleaned", () => {
  assert.equal(generalSettingsSchema.parse({ "workspace.googleDomain": " @Example.COM " })["workspace.googleDomain"], "example.com");
  assert.deepEqual(generalSettingsSchema.parse({}), {});
  for (const bad of [{ nope: 1 }, { "workspace.maxUploadMb": 50 }, { "workspace.trashDays": 8 }, { "invites.teamspaceIds": Array(21).fill("028862af-2e4f-4794-9d59-7a6602acb308") }]) assert.equal(generalSettingsSchema.safeParse(bad).success, false);
});

test("who may set what", () => {
  for (const k of WORKSPACE_GENERAL_KEYS) assert.deepEqual((["owner", "admin", "member", "guest"] as const).map((r) => canSetGeneralSetting(r, k)), [true, true, false, false], k);
  assert.deepEqual(PERSON_GENERAL_KEYS.map((k) => canSetGeneralSetting("member", k)), [true, true]);
  assert.deepEqual(PERSON_GENERAL_KEYS.map((k) => canSetGeneralSetting("guest", k)), [true, false]);
});

test("an older screen's save keeps a stored built-in choice unless it could mean a reset", () => {
  const keys = (sent: Record<string, unknown>, inherited: Record<string, unknown>, cleared?: string[]) => builtinChoicesToKeep(sent, inherited, cleared).map(([k]) => k);
  const builtin = Object.fromEntries(FORMAT_KEYS.map((k) => [k, DEFAULTS[k]]));
  assert.deepEqual(keys({}, builtin), [...FORMAT_KEYS]);
  assert.equal(keys({ "tables.dateFormat": "mdy" }, builtin).includes("tables.dateFormat"), false);
  assert.equal(keys({}, { ...builtin, "tables.dateFormat": "mdy" }).includes("tables.dateFormat"), false);
  assert.equal(keys({}, builtin, ["tables.dateFormat"]).includes("tables.dateFormat"), false);
});

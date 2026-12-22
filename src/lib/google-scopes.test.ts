import assert from "node:assert/strict";
import { test } from "node:test";
import { CALENDAR_SCOPE, CONNECT_SCOPES, DRIVE_FULL_SCOPE, DRIVE_READ_SCOPE, GMAIL_SEND_SCOPE, googleCaps, googleFeatures, isScopeSet, MEET_SPACE_SCOPE, SCOPE_SETS } from "./google-scopes";

test("the one-click set is Meet, Calendar, Gmail send and full Drive, with no Gmail read", () => {
  assert.deepEqual([...CONNECT_SCOPES], ["openid", "email", CALENDAR_SCOPE, MEET_SPACE_SCOPE, GMAIL_SEND_SCOPE, DRIVE_FULL_SCOPE]);
  assert.ok(!CONNECT_SCOPES.some((s) => s.includes("gmail.readonly")));
});
test("only named sets are accepted from the browser", () => {
  for (const k of Object.keys(SCOPE_SETS)) assert.ok(isScopeSet(k));
  for (const bad of ["", "toString", "__proto__", "drive", null, undefined, "https://www.googleapis.com/auth/drive"]) assert.ok(!isScopeSet(bad), String(bad));
});
test("full Drive also switches on viewing; read-only does not switch on saving", () => {
  assert.deepEqual(googleCaps([DRIVE_READ_SCOPE]), { driveRead: true, driveWrite: false, calendar: false, meet: false, gmail: false });
  assert.equal(googleCaps([DRIVE_FULL_SCOPE]).driveRead, true);
  assert.equal(googleCaps([DRIVE_FULL_SCOPE]).driveWrite, true);
  assert.equal(googleCaps(["openid"]).driveRead, false);
});
test("features list one row each and name a reason when off", () => {
  const f = googleFeatures(googleCaps([...CONNECT_SCOPES]));
  assert.deepEqual(f.map((x) => [x.id, x.on]), [["gmail", true], ["calendar", true], ["meet", true], ["drive", true]]);
  assert.match(googleFeatures(googleCaps(["openid"]))[3].reason ?? "", /Drive/);
  assert.ok(googleFeatures(null).every((x) => !x.on && x.reason));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeDriveQuery, isDriveId, openInGoogle, parseGoogleUrl, previewKindOf } from "./drive";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
test("parseGoogleUrl recognises every address the PRD lists and nothing else", () => {
  const cases: [string, unknown][] = [
    [`https://docs.google.com/document/d/${ID}/edit`, { kind: "file", id: ID, app: "doc" }],
    [`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`, { kind: "file", id: ID, app: "sheet" }],
    [`https://docs.google.com/presentation/d/${ID}/edit`, { kind: "file", id: ID, app: "slides" }],
    [`https://docs.google.com/forms/d/${ID}/edit`, { kind: "file", id: ID, app: "form" }],
    [`https://docs.google.com/document/u/1/d/${ID}/edit`, { kind: "file", id: ID, app: "doc" }],
    [`https://drive.google.com/file/d/${ID}/view?usp=sharing`, { kind: "file", id: ID, app: "drive" }],
    [`https://drive.google.com/open?id=${ID}`, { kind: "file", id: ID, app: "drive" }],
    [`https://drive.google.com/drive/folders/${ID}`, { kind: "folder", id: ID, app: "drive" }],
    [`https://drive.google.com/drive/u/2/folders/${ID}?hl=en`, { kind: "folder", id: ID, app: "drive" }],
  ];
  for (const [u, want] of cases) assert.deepEqual(parseGoogleUrl(u), want, u);
  for (const bad of ["http://docs.google.com/document/d/" + ID, `https://evil.example/document/d/${ID}`, `https://docs.google.com.evil.example/document/d/${ID}`, `https://docs.google.com/document/d/short`, "https://drive.google.com/open?id=a", "javascript:alert(1)", "not a url", `https://docs.google.com/unknown/d/${ID}`]) assert.equal(parseGoogleUrl(bad), null, bad);
});
test("preview kinds follow the PRD table", () => {
  const t: [string, string][] = [["application/vnd.google-apps.document", "doc"], ["application/vnd.google-apps.spreadsheet", "sheet"], ["application/vnd.google-apps.presentation", "slides"], ["application/vnd.google-apps.form", "form"], ["image/png", "image"], ["application/pdf", "pdf"], ["video/mp4", "video"], ["audio/mpeg", "audio"], ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "office"], ["application/vnd.ms-excel", "office"], ["application/vnd.google-apps.folder", "folder"], ["application/zip", "other"]];
  for (const [m, k] of t) assert.equal(previewKindOf(m), k, m);
});
test("search text and ids are made safe", () => {
  assert.equal(escapeDriveQuery(`a'b\\c`), `a\\'b\\\\c`);
  assert.ok(isDriveId("abc_DEF-123"));
  for (const bad of ["", "a b", "a'b", "../x", "a".repeat(101), 5, null]) assert.ok(!isDriveId(bad), String(bad));
});
test("open in Google only produces Google https addresses and adds the account", () => {
  assert.equal(openInGoogle(`https://drive.google.com/file/d/${ID}/view`, "a@example.com"), `https://drive.google.com/file/d/${ID}/view?authuser=a%40example.com`);
  assert.equal(openInGoogle("javascript:alert(1)", null), null);
  assert.equal(openInGoogle("https://evil.example/x", null), null);
});

import { driveCard, type DriveCardState, type DriveLinkFacts } from "./drive";
const LINK: DriveLinkFacts = { id: "l1", name: "Festive launch", kind: "file", previewKind: "doc", sizeBytes: 123, driveModifiedAt: "2026-12-01T10:00:00Z", webViewLink: "https://docs.google.com/document/d/ABCDEFGHIJ1/edit", driveFileId: "ABCDEFGHIJ1" };
test("only an open card carries details: every other state is the name and nothing else", () => {
  const keys = (s: DriveCardState, x = {}) => Object.keys(driveCard(LINK, s, x)).sort().join(",");
  assert.equal(keys("open", { email: "a@example.com" }), "linkId,name,open,state");
  assert.equal(keys("external"), "linkId,name,openUrl,state");
  assert.equal(keys("no_access"), "linkId,name,request,state");
  for (const s of ["trashed", "not_connected", "needs_reconnect", "scope_missing", "unavailable"] as const) assert.equal(keys(s), "linkId,name,state", s);
  // and nothing about the file leaks into the serialised form of a closed card
  for (const s of ["no_access", "trashed", "not_connected", "needs_reconnect", "scope_missing", "unavailable"] as const) {
    const j = JSON.stringify(driveCard(LINK, s));
    for (const secret of ["doc", "123", "2026-12-01", "docs.google.com", "ABCDEFGHIJ1", "Doc"]) assert.ok(!j.includes(secret), `${s} leaks ${secret}`);
  }
  assert.match(JSON.stringify(driveCard(LINK, "open", { email: "a@example.com" })), /authuser=a%40example\.com/);
});

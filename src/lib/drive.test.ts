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

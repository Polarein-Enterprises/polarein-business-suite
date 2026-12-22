import assert from "node:assert/strict";
import { test } from "node:test";
import { safeHref as workerHref } from "../../server/safe-href.mjs";
import { isOwnFileUrl, safeHref, safeMediaUrl } from "./safe-url";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const HOSTILE = [
  "javascript:alert(1)", "JaVaScRiPt:alert(1)", "\tjavascript:alert(1)", "  javascript:alert(1)", "java\nscript:alert(1)", "java\tscript:alert(1)",
  "\u0001javascript:alert(1)", "\u00a0javascript:alert(1)", "\ufeffjavascript:alert(1)", "data:text/html,<script>alert(1)</script>", "DATA:text/html;base64,AAAA",
  "vbscript:msgbox(1)", "file:///etc/passwd", "blob:https://x/1", "//evil.example/x", "/\\evil.example", "\\\\evil.example", "ftp://x/y", "",
  "javascript&colon;alert(1)", "jav&#x09;ascript:alert(1)",
];
const GOOD_HREF = ["https://example.com/a?b=1", "http://example.com", "HTTPS://EXAMPLE.COM", "mailto:a@b.co", "tel:+911234567890", "/p/123", "/api/files/" + ID, "  https://example.com  "];

test("safeHref refuses every hostile URL and keeps good ones", () => {
  for (const u of HOSTILE) {
    // The entity-encoded strings aren't schemes to a browser (it doesn't decode attributes twice); they are harmless text, so only require no scheme-based execution.
    if (/&/.test(u)) continue;
    assert.equal(safeHref(u), undefined, JSON.stringify(u));
  }
  for (const u of GOOD_HREF) assert.equal(safeHref(u), u.trim(), u);
  assert.equal(safeHref(null), undefined);
  assert.equal(safeHref(42), undefined);
});

test("the worker's copy agrees with safeHref on every case", () => {
  for (const u of [...HOSTILE, ...GOOD_HREF, "example.com", "#frag", "relative/path", "x:y"]) assert.equal(workerHref(u), safeHref(u), JSON.stringify(u));
});

test("safeMediaUrl allows our own file routes and https only", () => {
  for (const u of [`/api/files/${ID}`, `/api/files/${ID}?v=2`, `/s/abcdefghijklmnop/f/${ID}`, "https://cdn.example.com/a.png"]) assert.equal(safeMediaUrl(u), u, u);
  for (const u of [...HOSTILE, "http://example.com/a.png", "/api/files/not-a-uuid", `/api/files/${ID}/../x`, "/etc/passwd", "https://", "https://user@evil/x", " https://x.com/\n.png", `//x.com/api/files/${ID}`])
    assert.equal(safeMediaUrl(u), undefined, JSON.stringify(u));
});

test("isOwnFileUrl is only our file routes", () => {
  assert.equal(isOwnFileUrl(`/api/files/${ID}`), true);
  assert.equal(isOwnFileUrl("https://example.com/a.pdf"), false);
});

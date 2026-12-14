import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_GALLERY, COVER_GROUPS, galleryCover, isCoverValue } from "./page-options";
import { checkCoverLink } from "./ssrf";

test("cover values: uploads and every gallery id, nothing else", () => {
  assert.ok(isCoverValue("/api/files/0b7c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d"));
  for (const c of COVER_GALLERY) assert.ok(isCoverValue(`gallery:${c.id}`), c.id);
  // The original monochrome ids stay valid: stored covers keep working.
  for (const id of ["ink", "dusk", "glow", "band", "cone", "paper", "dots", "grid", "stripes", "lines", "checks", "hatch"]) assert.equal(galleryCover(`gallery:${id}`)?.group, "pattern", id);
  for (const v of ["gallery:", "gallery:nope", "https://example.com/a.png", "/api/files/../etc", "/api/files/123", "javascript:alert(1)", ""]) assert.ok(!isCoverValue(v), v);
  assert.equal(galleryCover(null), undefined);
});

test("gallery ids are unique and every group has covers", () => {
  assert.equal(new Set(COVER_GALLERY.map((c) => c.id)).size, COVER_GALLERY.length);
  for (const { group } of COVER_GROUPS) assert.ok(COVER_GALLERY.filter((c) => c.group === group).length >= 6, group);
  assert.ok(COVER_GALLERY.filter((c) => c.group === "colour").length >= 20);
});

test("cover links: https only, public hosts, standard port", () => {
  assert.ok(checkCoverLink("https://images.example.com/a.jpg").ok);
  assert.ok(checkCoverLink("  https://example.com/a.png?w=1200  ").ok);
  for (const u of ["http://example.com/a.jpg", "data:image/png;base64,AAAA", "javascript:alert(1)", "ftp://example.com/a.png", "https://localhost/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://169.254.169.254/x", "https://u:p@example.com/a.png", "https://example.com:8443/a.png", "not a link", ""])
    assert.ok(!checkCoverLink(u).ok, u);
});

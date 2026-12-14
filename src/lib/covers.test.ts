import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_ALIASES, COVER_GALLERY, COVER_GROUPS, coverTone, dropHero, galleryCover, isCoverValue, placeHero, readPageOptions } from "./page-options";
import { checkCoverLink } from "./ssrf";

test("cover values: uploads and every gallery id, nothing else", () => {
  assert.ok(isCoverValue("/api/files/0b7c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d"));
  for (const c of COVER_GALLERY) assert.equal(galleryCover(`gallery:${c.id}`), c, c.id);
  for (const v of ["gallery:", "gallery:nope", "gallery:__proto__", "gallery:toString", "https://example.com/a.png", "/api/files/../etc", "/api/files/123", "javascript:alert(1)", ""]) assert.ok(!isCoverValue(v), v);
  assert.equal(galleryCover(null), undefined);
});

test("retired ids still resolve, to a cover in the gallery", () => {
  // The first gallery: 12 colours, 12 gradients, 12 monochrome patterns, 6 textures. g-ember is in use.
  const old = ["c-red", "c-orange", "c-amber", "c-olive", "c-green", "c-teal", "c-blue", "c-indigo", "c-purple", "c-pink", "c-brown", "c-slate", "g-sunrise", "g-peach", "g-rose", "g-dusk", "g-ocean", "g-sky", "g-mint", "g-forest", "g-lavender", "g-night", "g-ember", "g-aurora", "ink", "dusk", "glow", "band", "cone", "paper", "dots", "grid", "stripes", "lines", "checks", "hatch", "t-grain", "t-sand", "t-waves", "t-topo", "t-triangles", "t-paper"];
  assert.equal(Object.keys(COVER_ALIASES).length, old.length);
  for (const id of old) {
    assert.ok(isCoverValue(`gallery:${id}`), id);
    assert.equal(galleryCover(`gallery:${id}`)?.id, COVER_ALIASES[id], id);
    assert.ok(!COVER_GALLERY.some((c) => c.id === id), `${id} is an alias, not a live id`);
  }
});

test("gallery: unique ids, 36 to 48 covers, every group filled, each value under 2 KB", () => {
  assert.equal(new Set(COVER_GALLERY.map((c) => c.id)).size, COVER_GALLERY.length);
  assert.ok(COVER_GALLERY.length >= 36 && COVER_GALLERY.length <= 48, String(COVER_GALLERY.length));
  for (const { group } of COVER_GROUPS) assert.ok(COVER_GALLERY.filter((c) => c.group === group).length >= 6, group);
  for (const c of COVER_GALLERY) {
    assert.ok(c.css.length <= 2048, `${c.id}: ${c.css.length} bytes`);
    assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(c.css), `${c.id} loads nothing external`);
  }
});

test("cover tone: pale gallery covers take dark text, uploads a scrim", () => {
  assert.equal(coverTone("gallery:solid-bone"), "light");
  assert.equal(coverTone("gallery:solid-ink"), "dark");
  assert.equal(coverTone("gallery:paper"), "light"); // alias of solid-bone
  assert.equal(coverTone("/api/files/0b7c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d"), "image");
});

test("hero: placed inside the safe margin at any width", () => {
  const block = { w: 400, h: 80 };
  // Left-aligned at 50 %, wide cover: the left edge sits at the middle.
  assert.deepEqual(placeHero({ x: 50, y: 50, align: "left" }, { w: 1440, h: 240 }, block), { x: 720, y: 120 });
  // Right-aligned at 100 %: the right edge stops at the 32 px margin; bottom is clamped too.
  assert.deepEqual(placeHero({ x: 100, y: 100, align: "right" }, { w: 1440, h: 240 }, block), { x: 1440 - 32 - 400, y: 240 - 32 - 80 });
  // Centred: the block's centre is on x.
  assert.equal(placeHero({ x: 50, y: 0, align: "center" }, { w: 1000, h: 240 }, block).x, 300);
  // Phone: 16 px margin, and a block wider than the cover pins to the left margin rather than going negative.
  assert.deepEqual(placeHero({ x: 90, y: 90, align: "left" }, { w: 375, h: 180 }, { w: 343, h: 60 }), { x: 16, y: 104 });
  assert.equal(placeHero({ x: 90, y: 10, align: "left" }, { w: 300, h: 180 }, { w: 400, h: 60 }).x, 16);
});

test("hero: a drop snaps to margins, thirds and centre, and is stored as %", () => {
  const cover = { w: 1200, h: 300 };
  // Centre line within 8 px: the box's centre snaps to 600.
  const c = dropHero({ x: 395, y: 100, w: 400, h: 80 }, cover, "center");
  assert.equal(c.rect.x, 400);
  assert.deepEqual(c.pos, { x: 50, y: 33.3, align: "center" });
  assert.ok(c.guides.x.includes(600));
  // Near the left margin: snaps to 32; dragged past the bottom: clamped above the margin.
  const l = dropHero({ x: 37, y: 290, w: 300, h: 60 }, cover, "left", true);
  assert.equal(l.rect.x, 32);
  assert.equal(l.rect.y, 300 - 32 - 60);
  assert.equal(l.pos.shadow, true);
  // Right-aligned stores the right edge.
  assert.equal(dropHero({ x: 868, y: 40, w: 300, h: 60 }, cover, "right").pos.x, Math.round(((1200 - 32) / 1200) * 1000) / 10);
});

test("hero position is a page option: valid values kept, junk dropped", () => {
  assert.deepEqual(readPageOptions({ heroPos: { x: 10, y: 20, align: "left" } }), { heroPos: { x: 10, y: 20, align: "left" } });
  assert.deepEqual(readPageOptions({ heroPos: null }), { heroPos: null });
  for (const bad of [{ x: 120, y: 0, align: "left" }, { x: 1, y: 1 }, { x: 1, y: 1, align: "middle" }, "top"]) assert.deepEqual(readPageOptions({ heroPos: bad }), {}, JSON.stringify(bad));
});

test("cover links: https only, public hosts, standard port", () => {
  assert.ok(checkCoverLink("https://images.example.com/a.jpg").ok);
  assert.ok(checkCoverLink("  https://example.com/a.png?w=1200  ").ok);
  for (const u of ["http://example.com/a.jpg", "data:image/png;base64,AAAA", "javascript:alert(1)", "ftp://example.com/a.png", "https://localhost/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://169.254.169.254/x", "https://u:p@example.com/a.png", "https://example.com:8443/a.png", "not a link", ""])
    assert.ok(!checkCoverLink(u).ok, u);
});

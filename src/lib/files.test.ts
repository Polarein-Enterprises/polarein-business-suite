import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanName, contentDisposition, isInline, parseRange, resolveMime } from "./files";

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "rest");

test("resolveMime trusts the content, not the client", () => {
  assert.equal(resolveMime(PNG, "text/html"), "image/png");
  assert.equal(resolveMime(bytes([0xff, 0xd8, 0xff, 0xe0]), ""), "image/jpeg");
  assert.equal(resolveMime(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "), ""), "image/webp");
  assert.equal(resolveMime(bytes([0, 0, 0, 0x1c], "ftypavif"), ""), "image/avif");
  assert.equal(resolveMime(bytes([0, 0, 0, 0x1c], "ftypisom"), ""), "video/mp4");
  assert.equal(resolveMime(bytes("%PDF-1.7"), "application/octet-stream"), "application/pdf");
  // A claimed inline type we can't confirm must not be shown inline.
  assert.equal(resolveMime(bytes("<script>alert(1)</script>"), "image/png"), "application/octet-stream");
  assert.equal(resolveMime(bytes("<svg/>"), "image/svg+xml"), "image/svg+xml");
  assert.equal(resolveMime(bytes("<html>"), "text/html; charset=utf-8"), "text/html");
  assert.equal(resolveMime(bytes("x"), "bad\r\nX-Evil: 1"), "application/octet-stream");
});

test("only safe media types are inline", () => {
  for (const m of ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "video/mp4", "audio/mpeg", "application/pdf"]) assert.equal(isInline(m), true, m);
  for (const m of ["image/svg+xml", "text/html", "application/xhtml+xml", "text/xml", "image/heic", "application/octet-stream"]) assert.equal(isInline(m), false, m);
  assert.match(contentDisposition("image/svg+xml", "a.svg"), /^attachment;/);
  assert.match(contentDisposition("image/png", "a.png"), /^inline;/);
});

test("filenames are safe in headers", () => {
  assert.equal(cleanName("../../etc/passwd"), "passwd");
  assert.equal(cleanName("C:\\x\\évil\n.png"), "évil.png");
  assert.equal(cleanName("   "), "file");
  assert.equal(contentDisposition("text/plain", 'é "q".txt'), `attachment; filename="_ _q_.txt"; filename*=UTF-8''%C3%A9%20%22q%22.txt`);
});

test("parseRange handles single ranges", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=900-", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=0-5000", 1000), { start: 0, end: 999 });
  assert.equal(parseRange("bytes=1000-", 1000), "unsatisfiable");
  assert.equal(parseRange(null, 1000), null);
  assert.equal(parseRange("bytes=0-1,5-6", 1000), null);
});

test("HEIC and AVIF are told apart by their brands", () => {
  const ftyp = (major: string, ...compat: string[]) => bytes([0, 0, 0, 16 + 4 * compat.length], "ftyp", major, [0, 0, 0, 0], ...compat);
  assert.equal(resolveMime(ftyp("heic", "mif1", "heic"), ""), "image/heic");
  assert.equal(resolveMime(ftyp("mif1", "mif1", "heic"), ""), "image/heic");
  assert.equal(resolveMime(ftyp("mif1", "mif1", "avif"), ""), "image/avif");
  assert.equal(resolveMime(ftyp("hevc", "mif1"), ""), "image/heic");
});

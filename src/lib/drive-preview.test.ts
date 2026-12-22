import assert from "node:assert/strict";
import { test } from "node:test";
import { clampPreviewHeight, drivePreviewAddress, isInlineImage } from "./drive";

test("preview addresses: Google viewers only, account hint, none for folders and Forms", () => {
  assert.equal(drivePreviewAddress("doc", "ABCDEFGHIJ1", "a@b.co"), "https://docs.google.com/document/d/ABCDEFGHIJ1/preview?authuser=a%40b.co");
  assert.equal(drivePreviewAddress("sheet", "ABCDEFGHIJ1"), "https://docs.google.com/spreadsheets/d/ABCDEFGHIJ1/preview");
  assert.match(drivePreviewAddress("slides", "ABCDEFGHIJ1")!, /presentation\/d\/ABCDEFGHIJ1\/embed\?start=false&loop=false/);
  for (const k of ["pdf", "video", "audio", "office", "other"] as const) assert.match(drivePreviewAddress(k, "ABCDEFGHIJ1")!, /^https:\/\/drive\.google\.com\/file\/d\/ABCDEFGHIJ1\/preview/);
  assert.equal(drivePreviewAddress("folder", "ABCDEFGHIJ1"), null);
  assert.equal(drivePreviewAddress("form", "ABCDEFGHIJ1"), null);
  assert.equal(drivePreviewAddress("doc", "../evil?x"), null);
});
test("height clamps to 200..1200; inline types are the four rasters", () => {
  assert.equal(clampPreviewHeight(50), 200);
  assert.equal(clampPreviewHeight(5000), 1200);
  assert.equal(clampPreviewHeight(0, 360), 360);
  assert.ok(isInlineImage("image/png") && isInlineImage("image/webp; x=1"));
  assert.ok(!isInlineImage("image/svg+xml") && !isInlineImage("image/heic") && !isInlineImage("text/html"));
});

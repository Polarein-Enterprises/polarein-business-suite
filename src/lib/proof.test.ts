import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTime, pinVisibleAt, proofHref, proofKind, toBasisPoints } from "./proof";

test("only images, PDFs and videos can be proofed", () => {
  assert.equal(proofKind("image/jpeg"), "image");
  assert.equal(proofKind("application/pdf"), "pdf");
  assert.equal(proofKind("video/mp4"), "video");
  for (const m of ["audio/mpeg", "image/svg+xml", "image/heic", "text/html", "application/zip"]) assert.equal(proofKind(m), null, m);
});

test("Open proofing links only app files", () => {
  assert.equal(proofHref("/api/files/0b7c2a4e-1d2f-4c3b-9a8e-123456789abc"), "/proof/0b7c2a4e-1d2f-4c3b-9a8e-123456789abc");
  assert.equal(proofHref("https://example.com/a.png"), null);
  assert.equal(proofHref("/api/files/../../etc"), null);
  assert.equal(proofHref(undefined), null);
});

test("pin positions are clamped hundredths of a percent", () => {
  assert.equal(toBasisPoints(50, 200), 2500);
  assert.equal(toBasisPoints(-5, 200), 0);
  assert.equal(toBasisPoints(300, 200), 10000);
  assert.equal(toBasisPoints(10, 0), 0);
});

test("video pins show near their time", () => {
  assert.equal(pinVisibleAt(null, 99_000), true);
  assert.equal(pinVisibleAt(10_000, 11_000), true);
  assert.equal(pinVisibleAt(10_000, 12_000), false);
  assert.equal(formatTime(75_400), "1:15");
});

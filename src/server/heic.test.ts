import assert from "node:assert/strict";
import { test } from "node:test";
import { jpegName, resolveMime } from "@/lib/files";
import { declaredPixels, normalizeImage } from "./heic";

// 16 x 16 gradient, made with macOS `sips -s format heic tiny.png --out tiny.heic`.
const HEIC = Uint8Array.from(Buffer.from("AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABhm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAOZpcHJwAAAAxWlwY28AAAATY29scm5jbHgAAgACAAaAAAAADGNsbGkAywBAAAAAFGlzcGUAAAAAAAAAEAAAABAAAAAJaXJvdAAAAAAQcGl4aQAAAAADCAgIAAAAcWh2Y0MBA3AAAACwAAAAAAAe8AD8/fj4AAALA6AAAQAXQAEMAf//A3AAAAMAsAAAAwAAAwAecCShAAEAI0IBAQNwAAADALAAAAMAAAMAHqAUIEHAkwziHuRZVNwICBgCogABAAlEAcBhcshAUyQAAAAZaXBtYQAAAAAAAAABAAEGgQIDBYaEAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAAboAAABcAAAAAW1kYXQAAAAAAAAAbAAAAFgoAa+jfyqT7vYnhMEkW9BnA8EZkHDpOjTNCpzuV4WC+ZHVtuviMLT67bCVp+eu05au8nhRl++P/+B6Glgn/8SkXmYEf0A2GzQv/6zGIdhjbO/dZITXpVw/", "base64"));

test("an iPhone HEIC photo is stored as a JPEG with the same name", async () => {
  assert.equal(resolveMime(HEIC, "application/octet-stream"), "image/heic");
  const out = await normalizeImage({ bytes: HEIC, name: "IMG_0001.HEIC", mime: "image/heic" });
  assert.equal(out.mime, "image/jpeg");
  assert.equal(out.name, "IMG_0001.jpg");
  assert.equal(resolveMime(out.bytes, ""), "image/jpeg");
});

test("other files pass through, and a broken HEIC throws", async () => {
  const png = { bytes: new Uint8Array([0x89, 0x50]), name: "a.png", mime: "image/png" };
  assert.equal(await normalizeImage(png), png);
  await assert.rejects(normalizeImage({ bytes: HEIC.subarray(0, 100), name: "x.heic", mime: "image/heic" }));
  assert.equal(jpegName("photo.heif"), "photo.jpg");
  assert.equal(jpegName("scan"), "scan.jpg");
});

test("a HEIC that declares a huge picture is refused before decoding", async () => {
  assert.equal(declaredPixels(HEIC), 16 * 16);
  const bomb = Uint8Array.from(HEIC);
  const at = Buffer.from(bomb).indexOf("ispe");
  new DataView(bomb.buffer).setUint32(at + 8, 20_000);
  new DataView(bomb.buffer).setUint32(at + 12, 20_000);
  assert.equal(declaredPixels(bomb), 400_000_000);
  await assert.rejects(normalizeImage({ bytes: bomb, name: "bomb.heic", mime: "image/heic" }), /too large/);
});

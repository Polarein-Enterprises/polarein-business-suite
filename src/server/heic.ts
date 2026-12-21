/*
 * WS-6 iPhone photos: HEIC/HEIF is converted to JPEG on upload, because browsers other than Safari
 * can't show it. heic-convert (ISC) decodes with libheif-js (LGPL-3.0, WASM); sharp's bundled
 * libvips can't, it ships without an HEVC decoder (checked: "HEVC ... has not been built in").
 * No "server-only" import so the node:test can load it; only the upload route uses it.
 * ponytail: decodes in-process (~4 bytes per pixel, ~200 MB for a 48 MP photo). Move to a worker if uploads queue up.
 */
import convert from "heic-convert";
import { jpegName } from "@/lib/files";

const MAX_PIXELS = 50_000_000;

/** The largest image size (width x height) declared in the HEIC's "ispe" boxes (size 20, "ispe", flags, width, height), read without decoding; 0 if none. */
export function declaredPixels(bytes: Uint8Array): number {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let max = 0;
  for (let i = b.indexOf("ispe"); i >= 4; i = b.indexOf("ispe", i + 4)) {
    if (i + 16 > b.length) break;
    if (b.readUInt32BE(i - 4) === 20) max = Math.max(max, b.readUInt32BE(i + 8) * b.readUInt32BE(i + 12));
  }
  return max;
}

/** The upload as it should be stored: HEIC becomes a JPEG named <name>.jpg; anything else is unchanged. Throws if the HEIC can't be decoded. */
export async function normalizeImage(file: { bytes: Uint8Array; name: string; mime: string }) {
  if (file.mime !== "image/heic") return file;
  // A tiny file can declare a huge picture; decoding it takes ~4 bytes per pixel, so refuse before decoding.
  if (declaredPixels(file.bytes) > MAX_PIXELS) throw new Error("That photo is too large to convert (over 50 megapixels).");
  const jpeg = await convert({ buffer: file.bytes, format: "JPEG", quality: 0.9 });
  return { bytes: new Uint8Array(jpeg), name: jpegName(file.name), mime: "image/jpeg" };
}

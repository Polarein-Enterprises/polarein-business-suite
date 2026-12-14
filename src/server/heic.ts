/*
 * WS-6 iPhone photos: HEIC/HEIF is converted to JPEG on upload, because browsers other than Safari
 * can't show it. heic-convert (ISC) decodes with libheif-js (LGPL-3.0, WASM); sharp's bundled
 * libvips can't, it ships without an HEVC decoder (checked: "HEVC ... has not been built in").
 * No "server-only" import so the node:test can load it; only the upload route uses it.
 * ponytail: decodes in-process (~4 bytes per pixel, ~200 MB for a 48 MP photo). Move to a worker if uploads queue up.
 */
import convert from "heic-convert";
import { jpegName } from "@/lib/files";

/** The upload as it should be stored: HEIC becomes a JPEG named <name>.jpg; anything else is unchanged. Throws if the HEIC can't be decoded. */
export async function normalizeImage(file: { bytes: Uint8Array; name: string; mime: string }) {
  if (file.mime !== "image/heic") return file;
  const jpeg = await convert({ buffer: file.bytes, format: "JPEG", quality: 0.9 });
  return { bytes: new Uint8Array(jpeg), name: jpegName(file.name), mime: "image/jpeg" };
}

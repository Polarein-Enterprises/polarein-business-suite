/*
 * WS-6 file uploads: the pure rules shared by the upload route, the download route and the client.
 * No Node or server imports here, so the client helper can use MAX_UPLOAD_BYTES too.
 */

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** 7.8 GP-12: the most an organisation may raise its own limit to (src/server/general/upload-limit.ts); the default is the 25 MB above. */
export const MAX_UPLOAD_CEILING_MB = 100;

/** Types the browser may show in the page. Everything else (SVG, HTML, XML, text...) downloads. */
const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
export const isInline = (mime: string) => INLINE_IMAGES.has(mime) || mime === "application/pdf" || mime.startsWith("video/") || mime.startsWith("audio/");

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1"]);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);

/** Reads the type from the first bytes. Only the types we would show inline, plus a few common ones. */
export function sniffMime(b: Uint8Array): string | null {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return "image/gif";
  if (ascii(b, 0, 5) === "%PDF-") return "application/pdf";
  if (ascii(b, 0, 4) === "RIFF") {
    const kind = ascii(b, 8, 12);
    if (kind === "WEBP") return "image/webp";
    if (kind === "WAVE") return "audio/wav";
    if (kind === "AVI ") return "video/x-msvideo";
  }
  if (ascii(b, 4, 8) === "ftyp") {
    const brand = ascii(b, 8, 12);
    // Compatible brands follow the minor version: a "mif1" file is AVIF if it lists avif, else HEIC.
    const compat = ascii(b, 16, Math.min(b.length, 256, (b[2] << 8) | b[3]));
    if (brand === "avif" || brand === "avis" || ((brand === "mif1" || brand === "msf1") && /avif/.test(compat))) return "image/avif";
    if (HEIC_BRANDS.has(brand)) return "image/heic";
    if (brand === "M4A ") return "audio/mp4";
    if (brand === "qt  ") return "video/quicktime";
    return "video/mp4";
  }
  if (starts(b, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  if (ascii(b, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(b, 0, 4) === "fLaC") return "audio/flac";
  if (ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return "audio/mpeg";
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) return "application/zip";
  return null;
}

/**
 * The type we store and serve. The content wins when we can read it. Otherwise the client's type is
 * kept only if it would download anyway: a claimed image/video/audio/PDF we couldn't confirm becomes
 * octet-stream, so a disguised file is never shown inline.
 */
export function resolveMime(bytes: Uint8Array, clientMime: string): string {
  const sniffed = sniffMime(bytes);
  if (sniffed) return sniffed;
  const claimed = clientMime.toLowerCase().split(";")[0].trim();
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(claimed) || isInline(claimed)) return "application/octet-stream";
  return claimed;
}

/** Original filename, trimmed of path parts and control characters. */
export const cleanName = (name: string) => name.replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255) || "file";

/** iPhone photos are stored as JPEG (src/server/heic.ts): same name, .jpg. */
export const jpegName = (name: string) => `${name.replace(/\.(heic|heif)$/i, "")}.jpg`;

export function contentDisposition(mime: string, name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${isInline(mime) ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** One "bytes=a-b" range. null = serve the whole file; "unsatisfiable" = 416. Multi-range is served whole. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "unsatisfiable" {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  let start: number, end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return "unsatisfiable";
  return { start, end };
}

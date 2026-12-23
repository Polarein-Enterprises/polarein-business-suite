/*
 * WS-6 iPhone photos: HEIC/HEIF is converted to JPEG on upload, because browsers other than Safari
 * can't show it. heic-convert (ISC) decodes with libheif-js (LGPL-3.0, WASM); sharp's bundled
 * libvips can't, it ships without an HEVC decoder (checked: "HEVC ... has not been built in").
 * No "server-only" import so the node:test can load it. The decode runs in a limited process (parse-worker.ts), two at once at most;
 * it takes ~4 bytes per pixel (~200 MB for a 48 MP photo).
 */
import { jpegName } from "@/lib/files";
import { PARSE_LIMITS, parseInWorker, type Who } from "./parse-worker";

const MAX_PIXELS = 50_000_000;

type Box = { type: string; at: number; end: number; size: number };

/** The boxes between two offsets. `size` is the 32-bit size field itself (1 means a 64-bit length follows). */
function boxes(b: Buffer, from: number, to: number): Box[] {
  const out: Box[] = [];
  for (let at = from; at + 8 <= to && out.length < 100_000; ) {
    const size = b.readUInt32BE(at);
    const long = size === 1 && at + 16 <= to;
    const length = long ? Number(b.readBigUInt64BE(at + 8)) : size === 0 ? to - at : size;
    const head = long ? 16 : 8;
    if (length < head || at + length > to) break;
    out.push({ type: b.toString("latin1", at + 4, at + 8), at: at + head, end: at + length, size });
    at += length;
  }
  return out;
}

/**
 * The picture size the HEIC's "meta" box declares, read without decoding: the largest "ispe", or a grid's tiles added up if that
 * is more. 0 if none can be read, or if an "ispe" isn't the plain 20-byte box every camera writes.
 */
export function declaredPixels(bytes: Uint8Array): number {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const inside = (box: Box | undefined, type: string, skip = 0) => (box ? boxes(b, box.at + skip, box.end).filter((x) => x.type === type) : []);
  try {
    let max = 0;
    for (const meta of boxes(b, 0, b.length).filter((x) => x.type === "meta")) {
      const iprp = inside(meta, "iprp", 4)[0];
      const props = boxes(b, ...((c) => [c?.at ?? 0, c?.end ?? 0] as const)(inside(iprp, "ipco")[0]));
      const areas = props.map((p) => {
        if (p.type !== "ispe") return 0;
        if (p.size !== 20) throw new Error("odd ispe");
        return b.readUInt32BE(p.at + 4) * b.readUInt32BE(p.at + 8);
      });
      max = Math.max(max, ...areas);
      // Which size each item has (ipma), then what each grid is put together from (iref "dimg").
      const sizes = new Map<number, number>();
      for (const ipma of inside(iprp, "ipma")) {
        const wideId = b[ipma.at] >= 1;
        const wideIndex = b[ipma.at + 3] & 1;
        let at = ipma.at + 8;
        for (let n = b.readUInt32BE(ipma.at + 4); n > 0 && at < ipma.end; n--) {
          const id = wideId ? b.readUInt32BE(at) : b.readUInt16BE(at);
          at += wideId ? 4 : 2;
          for (let k = b[at++]; k > 0; k--) {
            const index = wideIndex ? b.readUInt16BE(at) & 0x7fff : b[at] & 0x7f;
            at += wideIndex ? 2 : 1;
            sizes.set(id, Math.max(sizes.get(id) ?? 0, areas[index - 1] ?? 0));
          }
        }
      }
      for (const iref of inside(meta, "iref", 4)) {
        const wide = b[iref.at] >= 1 ? 4 : 2;
        for (const ref of boxes(b, iref.at + 4, iref.end).filter((x) => x.type === "dimg")) {
          let sum = 0;
          let at = ref.at + wide + 2;
          for (let n = b.readUInt16BE(ref.at + wide); n > 0 && at + wide <= ref.end; n--, at += wide) sum += sizes.get(wide === 4 ? b.readUInt32BE(at) : b.readUInt16BE(at)) ?? 0;
          max = Math.max(max, sum);
        }
      }
    }
    return max;
  } catch {
    return 0;
  }
}

/** The upload as it should be stored: HEIC becomes a JPEG named <name>.jpg; anything else is unchanged. Throws if the HEIC can't be decoded, ParseBusy if there is no place to read it. */
export async function normalizeImage(file: { bytes: Uint8Array; name: string; mime: string }, who?: Who) {
  if (file.mime !== "image/heic") return file;
  // A tiny file can declare a huge picture; decoding it takes ~4 bytes per pixel, so refuse before decoding.
  // HEIF requires the size box, and every iPhone photo has it: without a readable size there is nothing to check, so refuse.
  const pixels = declaredPixels(file.bytes);
  if (!pixels) throw new Error("That photo's size can't be read, so it can't be converted.");
  if (pixels > MAX_PIXELS) throw new Error("That photo is too large to convert (over 50 megapixels).");
  const out = await parseInWorker<{ jpeg?: Uint8Array; tooLarge?: boolean }>({ kind: "heic", bytes: file.bytes, maxPixels: MAX_PIXELS }, PARSE_LIMITS, who);
  if (!out.jpeg) throw new Error("That photo is too large to convert (over 50 megapixels).");
  return { bytes: new Uint8Array(out.jpeg), name: jpegName(file.name), mime: "image/jpeg" };
}

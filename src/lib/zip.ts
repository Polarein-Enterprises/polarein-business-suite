/*
 * Minimal .zip writer and reader for Markdown export and import (WS-12). Deflate or stored entries,
 * UTF-8 names, no zip64, no encryption: what Notion, macOS and our own export produce for text files.
 */
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

export type ZipEntry = { name: string; data: Uint8Array };
const MAX_ENTRIES = 5000;
const MAX_TOTAL = 200 * 1024 * 1024;

/** `store`: no compression, for bytes that are read again at once. */
export function makeZip(entries: ZipEntry[], { store = false } = {}): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const packed = store ? Buffer.from(e.data) : deflateRawSync(e.data);
    const crc = crc32(e.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(store ? 0 : 8, 8); // stored or deflate
    head.writeUInt32LE(0x00210000, 10); // 1980-01-01 00:00
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(e.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    head.copy(dir, 8, 6, 30); // flags, method, time, crc, sizes, name length
    dir.writeUInt32LE(offset, 42);
    local.push(head, name, packed);
    central.push(dir, name);
    offset += head.length + name.length + packed.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, ...central, end]));
}

/** Files in the archive (folders skipped). Throws on anything it can't read, or past the limits. */
export function readZip(bytes: Uint8Array, limits: { maxEntries?: number; maxTotal?: number; maxRatio?: number } = {}): ZipEntry[] {
  const { maxEntries = MAX_ENTRIES, maxTotal = MAX_TOTAL, maxRatio = Infinity } = limits;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("This isn't a .zip file.");
  const count = buf.readUInt16LE(end + 10);
  // Zip64 has a second end record that other unpackers would follow and this reader doesn't.
  if (count === 0xffff || buf.readUInt32LE(end + 12) === 0xffffffff || buf.readUInt32LE(end + 16) === 0xffffffff || (end >= 20 && buf.readUInt32LE(end - 20) === 0x07064b50)) throw new Error("This .zip is damaged or uses zip64, which can't be imported.");
  if (count > maxEntries) throw new Error("This .zip has too many files.");
  // Central directory first: sizes and ratio are checked before anything is unpacked.
  let p = buf.readUInt32LE(end + 16);
  const heads: { name: string; method: number; packedSize: number; size: number; at: number }[] = [];
  let total = 0;
  let packed = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error("This .zip is damaged.");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const packedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x0800 ? "utf8" : "latin1");
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error("Encrypted .zip files can't be imported.");
    if (size === 0xffffffff || packedSize === 0xffffffff) throw new Error("This .zip is too large once unpacked.");
    total += size;
    packed += packedSize;
    if (total > maxTotal) throw new Error("This .zip is too large once unpacked.");
    heads.push({ name, method, packedSize, size, at });
  }
  // The directory must end where the end record starts: other unpackers read every entry there, whatever the count says.
  if (p !== end) throw new Error("This .zip is damaged.");
  if (total > maxRatio * Math.max(packed, 1)) throw new Error("This .zip unpacks to far more than its size, so it can't be imported.");
  // Each entry may unpack only to its declared size, so a lying directory can't get past the limits above.
  return heads.map(({ name, method, packedSize, size, at }) => {
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const raw = buf.subarray(start, start + packedSize);
    const data = method === 0 ? (raw.length === size ? raw : null) : method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }) : null;
    if (!data) throw new Error(`"${name}" uses a compression this importer can't read.`);
    return { name, data: new Uint8Array(data) };
  });
}

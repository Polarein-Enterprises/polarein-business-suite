/*
 * 7.8 GP-4/GP-5: .tar.gz written and read as streams with Node's own modules; no file or archive is held whole in memory.
 * Writing makes regular ustar entries only. Reading treats the archive as hostile (see readArchive).
 */
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

export class ArchiveError extends Error {
  name = "ArchiveError";
}

export type ArchiveInput = {
  name: string;
  /** Exact byte length of the data; writing fails if the source differs. */
  size: number;
  data: Uint8Array | (() => AsyncIterable<Uint8Array>);
};
export type ArchiveEntry = {
  name: string;
  size: number;
  /** Iterate once, inside onEntry. Whatever is left unread is skipped. */
  body: AsyncIterable<Buffer>;
};
export type ArchiveLimits = { maxEntries: number; maxEntrySize: number; maxTotal: number; maxRatio: number; ratioFloor: number };

export const DEFAULT_LIMITS: ArchiveLimits = {
  maxEntries: 500_000,
  maxEntrySize: 4 * 1024 ** 3,
  /** Unpacked tar bytes, headers and padding included. */
  maxTotal: 50 * 1024 ** 3,
  maxRatio: 200,
  /** The ratio is judged only past this many unpacked bytes: tar padding makes small archives compress extremely well. */
  ratioFloor: 16 * 1024 ** 2,
};

const BLOCK = 512;
const MAX_OCTAL_SIZE = 8 ** 11 - 1;
const label = (name: string) => JSON.stringify(name.slice(0, 200));
const fail = (why: string, name?: string): never => {
  throw new ArchiveError(name === undefined ? why : `${why}: ${label(name)}`);
};
const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

/** Relative, forward slashes, no empty, "." or ".." segment, no control characters, no drive letter. */
function checkName(name: string, seen: Set<string>) {
  if (!name) fail("Entry with no name");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) fail("Absolute path in archive", name);
  if (name.includes("\\")) fail("Backslash in entry name", name);
  if (/[\x00-\x1f\x7f]/.test(name)) fail("Control character in entry name", name);
  if (name.split("/").some((s) => s === "" || s === "." || s === "..")) fail("Unsafe path in archive", name);
  // Case and Unicode form are folded: on macOS two such names are one file.
  const key = name.normalize("NFC").toLowerCase();
  if (seen.has(key)) fail("Duplicate entry", name);
  seen.add(key);
}

const sum = (head: Buffer) => head.reduce((n, byte, i) => n + (i >= 148 && i < 156 ? 32 : byte), 0);
const octal = (head: Buffer, value: number, at: number, width: number) => head.write(value.toString(8).padStart(width - 1, "0"), at, "latin1");

function header(name: string, size: number): Buffer {
  const head = Buffer.alloc(BLOCK);
  let short = name;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) {
      if (Buffer.byteLength(name.slice(0, i)) <= 155 && Buffer.byteLength(name.slice(i + 1)) <= 100) {
        prefix = name.slice(0, i);
        short = name.slice(i + 1);
        break;
      }
    }
    if (!prefix) fail("Entry name too long", name);
  }
  head.write(short, 0, 100, "utf8");
  octal(head, 0o600, 100, 8);
  octal(head, 0, 108, 8);
  octal(head, 0, 116, 8);
  octal(head, size, 124, 12);
  octal(head, 0, 136, 12);
  head.write("0", 156);
  head.write("ustar\u000000", 257, "latin1");
  head.write(prefix, 345, 155, "utf8");
  head.write(`${sum(head).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return head;
}

/** Streams the entries into `dest` as .tar.gz. The caller opens `dest` (for an export: flags "wx", mode 0600). */
export async function writeArchive(dest: Writable, entries: Iterable<ArchiveInput> | AsyncIterable<ArchiveInput>): Promise<void> {
  const seen = new Set<string>();
  async function* tar() {
    for await (const e of entries) {
      checkName(e.name, seen);
      if (!Number.isSafeInteger(e.size) || e.size < 0 || e.size > MAX_OCTAL_SIZE) fail("Entry size not supported", e.name);
      yield header(e.name, e.size);
      let written = 0;
      for await (const chunk of e.data instanceof Uint8Array ? [e.data] : e.data()) {
        written += chunk.length;
        if (written > e.size) fail("Source is larger than declared", e.name);
        yield chunk;
      }
      if (written !== e.size) fail("Source is smaller than declared", e.name);
      yield Buffer.alloc(padding(e.size));
    }
    yield Buffer.alloc(BLOCK * 2);
  }
  await pipeline(Readable.from(tar(), { objectMode: false }), createGzip(), dest);
}

function text(head: Buffer, at: number, width: number): string {
  const field = head.subarray(at, at + width);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? width : end).toString("utf8");
}
function number(head: Buffer, at: number, width: number): number | null {
  const s = head.toString("latin1", at, at + width).replace(/^ +|[ \0]+$/g, "");
  return /^[0-7]+$/.test(s) ? parseInt(s, 8) : null;
}

/**
 * Reads a .tar.gz, calling onEntry for each file in order. Refuses absolute paths, "..", backslashes, links, devices,
 * directories and other non-file entries, duplicate names, bad checksums, truncation and anything over the limits.
 * Entries reach onEntry before the rest of the archive has been checked: keep every effect (rows, files) provisional
 * until this promise resolves.
 */
export async function readArchive(source: Readable, onEntry: (entry: ArchiveEntry) => Promise<void>, limits: Partial<ArchiveLimits> = {}): Promise<void> {
  const max = { ...DEFAULT_LIMITS, ...limits };
  const gunzip = createGunzip();
  source.on("error", (e) => gunzip.destroy(e));
  source.pipe(gunzip);
  const chunks = gunzip[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let buf: Buffer = Buffer.alloc(0);
  let unpacked = 0;

  /** Up to `want` bytes; null at the end of the stream. */
  async function take(want: number): Promise<Buffer | null> {
    while (!buf.length) {
      let next: IteratorResult<Buffer>;
      try {
        next = await chunks.next();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code?.startsWith("Z_")) fail("The archive is damaged or not a .tar.gz");
        throw e;
      }
      if (next.done) return null;
      buf = next.value;
      unpacked += buf.length;
      if (unpacked > max.maxTotal) fail("The archive is too large once unpacked");
      if (unpacked > max.ratioFloor && unpacked > max.maxRatio * gunzip.bytesWritten) fail("The archive unpacks to far more than its size");
    }
    const out = buf.subarray(0, want);
    buf = buf.subarray(out.length);
    return out;
  }
  async function block(): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let need = BLOCK; need; ) {
      const part = (await take(need)) ?? fail("The archive is cut short");
      parts.push(part);
      need -= part.length;
    }
    return Buffer.concat(parts);
  }
  const zero = (b: Buffer) => b.every((byte) => byte === 0);

  const seen = new Set<string>();
  try {
    for (let count = 1; ; count++) {
      const head = await block();
      if (zero(head)) {
        if (!zero(await block())) fail("Bad end of archive");
        // Drain to the end so the gzip CRC is checked, and nothing hides after the end marker.
        for (let rest; (rest = await take(BLOCK * 128)); ) if (!zero(rest)) fail("Data after the end of the archive");
        return;
      }
      const prefix = text(head, 345, 155);
      const name = (prefix ? `${prefix}/` : "") + text(head, 0, 100);
      if (number(head, 148, 8) !== sum(head)) fail("Wrong checksum for entry", name);
      if (head.toString("latin1", 257, 262) !== "ustar") fail("Unsupported archive format at entry", name);
      if (head[156] !== 0x30 && head[156] !== 0) fail("Links, devices, folders and other special entries are not allowed", name);
      if (name.includes("\ufffd")) fail("Entry name is not valid UTF-8", name);
      if (count > max.maxEntries) fail("The archive has too many entries", name);
      checkName(name, seen);
      const size = number(head, 124, 12) ?? fail("Bad size for entry", name);
      if (size > max.maxEntrySize) fail("Entry is too large", name);

      let left = size;
      let open = true;
      async function chunk(): Promise<Buffer> {
        const part = (await take(left)) ?? fail("The archive is cut short at entry", name);
        left -= part.length;
        return part;
      }
      const body = (async function* () {
        while (open && left) yield await chunk();
      })();
      await onEntry({ name, size, body });
      open = false;
      while (left) await chunk();
      for (let pad = padding(size); pad; ) pad -= (await take(pad))?.length ?? fail("The archive is cut short at entry", name);
    }
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}

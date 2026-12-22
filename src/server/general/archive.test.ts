import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { ArchiveError, type ArchiveInput, type ArchiveLimits, readArchive, writeArchive } from "./archive";

async function pack(entries: ArchiveInput[]): Promise<Buffer> {
  const out = new PassThrough();
  const [bytes] = await Promise.all([buffer(out), writeArchive(out, entries)]);
  return bytes;
}
async function unpack(bytes: Buffer, limits?: Partial<ArchiveLimits>) {
  const files = new Map<string, Buffer>();
  const source = Readable.from((function* () {
    for (let i = 0; i < bytes.length; i += 1000) yield bytes.subarray(i, i + 1000);
  })(), { objectMode: false });
  await readArchive(source, async (e) => void files.set(e.name, Buffer.concat(await Array.fromAsync(e.body))), limits);
  return files;
}
const file = (name: string, text = "x"): ArchiveInput => ({ name, size: Buffer.byteLength(text), data: Buffer.from(text) });

/** A hand-made tar entry, so hostile headers the writer would never produce can be built. */
function entry(name: string, { type = "0", data = "x", size, checksum }: { type?: string; data?: string; size?: string; checksum?: string } = {}) {
  const h = Buffer.alloc(512);
  h.write(name, 0);
  h.write(size ?? Buffer.byteLength(data).toString(8).padStart(11, "0"), 124);
  h.write(type, 156);
  h.write("ustar\u000000", 257, "latin1");
  h.fill(" ", 148, 156);
  h.write(checksum ?? h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(data) / 512) * 512);
  body.write(data);
  return Buffer.concat([h, body]);
}
const END = Buffer.alloc(1024);
const tgz = (...parts: Buffer[]) => gzipSync(Buffer.concat(parts));
const refuses = (bytes: Buffer, why: RegExp, limits?: Partial<ArchiveLimits>) =>
  assert.rejects(unpack(bytes, limits), (e: Error) => e instanceof ArchiveError && why.test(e.message) && !e.message.includes("SECRET-BODY"));

test("round trip: empty, long-named, unicode and larger-than-buffer files, streamed", async () => {
  const big = randomBytes(5 * 1024 * 1024 + 7);
  const long = `${"d".repeat(120)}/${"f".repeat(90)}`;
  const bytes = await pack([
    file("manifest.json", "{}"),
    file("empty", ""),
    file(long, "long"),
    file("files/नाम.txt", "u"),
    {
      name: "files/big",
      size: big.length,
      data: async function* () {
        for (let i = 0; i < big.length; i += 70_000) yield big.subarray(i, i + 70_000);
      },
    },
  ]);
  const out = await unpack(bytes);
  assert.deepEqual([...out.keys()], ["manifest.json", "empty", long, "files/नाम.txt", "files/big"]);
  assert.equal(out.get("empty")!.length, 0);
  assert.equal(String(out.get(long)), "long");
  assert.ok(out.get("files/big")!.equals(big));
  assert.equal(gunzipSync(bytes).length % 512, 0);
});

test("unread and half-read bodies are skipped", async () => {
  const bytes = await pack([file("a", "a".repeat(100_000)), file("b", "b".repeat(100_000)), file("c", "c")]);
  const names: string[] = [];
  await readArchive(Readable.from([bytes], { objectMode: false }), async (e) => {
    names.push(e.name);
    if (e.name === "b") for await (const _ of e.body) break;
  });
  assert.deepEqual(names, ["a", "b", "c"]);
});

test("the writer refuses bad names and wrong sizes", async () => {
  for (const bad of [[file("../a")], [file("/a")], [file("a"), file("A")], [file("x".repeat(101))], [{ ...file("a"), size: 2 }], [{ ...file("a", "ab"), size: 1 }]])
    await assert.rejects(pack(bad), ArchiveError);
});

test("hostile names", async () => {
  const data = "SECRET-BODY";
  await refuses(tgz(entry("/etc/passwd", { data }), END), /Absolute path.*"\/etc\/passwd"/);
  await refuses(tgz(entry("C:x", { data }), END), /Absolute path/);
  await refuses(tgz(entry("a/../../b", { data }), END), /Unsafe path.*"a\/\.\.\/\.\.\/b"/);
  await refuses(tgz(entry("..", { data }), END), /Unsafe path/);
  await refuses(tgz(entry("a//b", { data }), END), /Unsafe path/);
  await refuses(tgz(entry("dir/", { data }), END), /Unsafe path/);
  await refuses(tgz(entry("a\\b", { data }), END), /Backslash/);
  await refuses(tgz(entry("a\nb", { data }), END), /Control character/);
  await refuses(tgz(entry("", { data }), END), /no name/);
  await refuses(tgz(entry("a", { data }), entry("a", { data }), END), /Duplicate entry: "a"/);
  await refuses(tgz(entry("a", { data }), entry("A", { data }), END), /Duplicate entry/);
});

test("links, devices, folders and extension entries", async () => {
  // hard link, symlink, char device, block device, folder, fifo, pax header, GNU long name
  for (const type of ["1", "2", "3", "4", "5", "6", "x", "L"]) await refuses(tgz(entry("a", { type, data: "" }), END), /not allowed: "a"/);
});

test("checksums, format and damage", async () => {
  await refuses(tgz(entry("a", { checksum: "000001\0 " }), END), /Wrong checksum for entry: "a"/);
  const old = entry("a");
  old.fill(0, 257, 265);
  old.fill(" ", 148, 156);
  old.write(old.subarray(0, 512).reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
  await refuses(tgz(old, END), /Unsupported archive format/);
  await refuses(tgz(entry("a", { size: "9999" }), END), /Bad size for entry: "a"/);
  await refuses(Buffer.from("not a gzip file at all"), /damaged/);
  const good = tgz(entry("a"), END);
  const badCrc = Buffer.from(good);
  badCrc[badCrc.length - 8] ^= 1;
  await refuses(badCrc, /damaged/);
  await refuses(good.subarray(0, good.length - 12), /damaged|cut short/);
  await refuses(tgz(entry("a")), /cut short/);
  await refuses(tgz(entry("a", { size: "00000010000" })), /cut short at entry: "a"/);
  await refuses(tgz(entry("a"), END, entry("b")), /after the end/);
  await refuses(tgz(entry("a"), Buffer.alloc(512), entry("b")), /Bad end/);
});

test("limits: entry count, entry size, total size, compression ratio", async () => {
  await refuses(tgz(entry("a"), entry("b"), END), /too many entries: "b"/, { maxEntries: 1 });
  await refuses(tgz(entry("a", { data: "y".repeat(11) }), END), /too large: "a"/, { maxEntrySize: 10 });
  await refuses(tgz(entry("a", { data: "y".repeat(5000) }), END), /too large once unpacked/, { maxTotal: 4000 });
  const bomb = await pack([{ name: "zeros", size: 20 * 1024 * 1024, data: Buffer.alloc(20 * 1024 * 1024) }]);
  await refuses(bomb, /far more than its size/);
  assert.equal((await unpack(bomb, { maxRatio: 100_000 })).get("zeros")!.length, 20 * 1024 * 1024);
});

test("a failing source and a failing consumer both reject", async () => {
  await assert.rejects(readArchive(new Readable({ read() { this.destroy(new Error("disk")); } }), async () => {}), /disk/);
  await assert.rejects(readArchive(Readable.from([tgz(entry("a"), END)], { objectMode: false }), async () => { throw new Error("stop"); }), /stop/);
});

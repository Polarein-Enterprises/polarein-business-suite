/*
 * A fake Google Drive for the 7.5 upload and move tests: resumable uploads (POST starts a session, PUT sends chunks with Content-Range,
 * a star range (bytes, star, slash, size) asks how much arrived), files.get, alt=media, export, trash (PATCH) and folders. One `fetch`, in memory, never a real
 * call. Faults: `dropPut` makes a chunk's PUT fail with a network error after storing half of it, for that many PUTs in a row;
 * `badMd5` makes Google report a wrong checksum. `onGet` runs before every files.get (tests cancel from there).
 */
import { createHash } from "node:crypto";

export type UpFile = { id: string; name: string; mime: string; bytes: Buffer; trashed: boolean; parents: string[]; appProperties?: Record<string, string> };
export function fakeUploadDrive(o: { dropPut?: number; badMd5?: boolean; onGet?: () => Promise<void>; folderCanAdd?: boolean; /** this many uploads store the file but never answer */ lostFinal?: number } = {}) {
  let lost = o.lostFinal ?? 0;
  const dead = new Set<string>();
  const files = new Map<string, UpFile>();
  const sessions = new Map<string, { file: UpFile; size: number }>();
  const calls: { method: string; url: string; range?: string }[] = [];
  let dropLeft = o.dropPut ?? 0;
  let n = 0;
  const md5 = (b: Buffer) => (o.badMd5 ? "0".repeat(32) : createHash("md5").update(b).digest("hex"));
  const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers });
  const view = (f: UpFile) => ({ id: f.id, name: f.name, mimeType: f.mime, parents: f.parents, size: String(f.bytes.length), md5Checksum: md5(f.bytes), trashed: f.trashed, webViewLink: `https://drive.google.com/file/d/${f.id}/view`, capabilities: { canEdit: true, canComment: true } });
  const fetchFake = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    calls.push({ method, url: url.toString(), range: h.get("content-range") ?? undefined });
    if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
      const b = JSON.parse(String(init?.body)) as { name: string; mimeType: string; parents: string[]; appProperties?: Record<string, string> };
      const id = `up-${++n}`;
      const file: UpFile = { id, name: b.name, mime: b.mimeType, bytes: Buffer.alloc(0), trashed: false, parents: b.parents, appProperties: b.appProperties };
      sessions.set(`s${n}`, { file, size: Number(h.get("x-upload-content-length")) });
      return json({}, 200, { location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=s${n}&uploadType=resumable` });
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "PUT") {
      const s = sessions.get(url.searchParams.get("upload_id") ?? "");
      if (!s) return json({ error: { code: 404 } }, 404);
      if (dead.has(url.searchParams.get("upload_id")!)) return json({ error: { code: 503 } }, 503);
      const range = h.get("content-range") ?? "";
      const part = init?.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0);
      const got = s.file.bytes.length;
      const reply = () => (got === 0 ? new Response(null, { status: 308 }) : new Response(null, { status: 308, headers: { range: `bytes=0-${got - 1}` } }));
      if (range.startsWith("bytes */")) return s.file.bytes.length === s.size && s.size > 0 ? json(view(s.file)) : reply();
      const from = Number(/bytes (\d+)-/.exec(range)?.[1] ?? 0);
      if (dropLeft > 0 && part.length) {
        if (dropLeft-- === (o.dropPut ?? 0) && from === got) s.file.bytes = Buffer.concat([s.file.bytes, part.subarray(0, Math.floor(part.length / 2))]); // half of it arrived
        throw new TypeError("network down");
      }
      if (from !== s.file.bytes.length) return json({ error: { code: 400 } }, 400);
      s.file.bytes = Buffer.concat([s.file.bytes, part]);
      if (s.file.bytes.length === s.size) {
        files.set(s.file.id, s.file);
        if (lost > 0) {
          lost--;
          dead.add(url.searchParams.get("upload_id")!);
          throw new TypeError("answer lost");
        }
        return json(view(s.file));
      }
      return new Response(null, { status: 308, headers: { range: `bytes=0-${s.file.bytes.length - 1}` } });
    }
    if (url.pathname === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const [, key, value] = /appProperties has \{ key='([^']+)' and value='([^']+)' \}/.exec(q) ?? [];
      const parent = /'([^']+)' in parents/.exec(q)?.[1] ?? "";
      return json({ files: [...files.values()].filter((f) => !f.trashed && f.parents.includes(parent) && f.appProperties?.[key] === value).map(view) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(url.pathname);
    if (m) {
      const f = files.get(m[1]);
      if (method === "PATCH") {
        if (!f) return json({ error: { code: 404 } }, 404);
        f.trashed = JSON.parse(String(init?.body)).trashed;
        return json(view(f));
      }
      await o.onGet?.();
      if (m[1].startsWith("folder")) return json({ id: m[1], name: "Folder", mimeType: "application/vnd.google-apps.folder", capabilities: { canAddChildren: o.folderCanAdd ?? true } });
      if (!f) return json({ error: { code: 404, errors: [{ reason: "notFound" }] } }, 404);
      if (m[2] || url.searchParams.get("alt") === "media") return new Response(new Uint8Array(f.bytes), { status: 200 });
      return json(view(f));
    }
    return json({ error: { code: 400 } }, 400);
  }) as unknown as typeof fetch;
  const add = (f: Partial<UpFile> & { id: string; bytes: Buffer }) => files.set(f.id, { name: "f.bin", mime: "application/octet-stream", trashed: false, parents: [], ...f });
  return { files, calls, fetch: fetchFake, add, uploads: () => calls.filter((c) => c.method === "POST" && c.url.includes("/upload/")).length };
}
export const upDeps = (fake: ReturnType<typeof fakeUploadDrive>) => ({ fetch: fake.fetch, sleep: async () => {}, token: async () => ({ ok: true as const, token: "tok" }), scopes: async () => ["https://www.googleapis.com/auth/drive"] as readonly string[] });

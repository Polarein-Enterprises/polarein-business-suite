/*
 * A fake Google Drive for tests and scripts/perf-drive.ts. One `fetch` that answers /drive/v3 (files.get, files.list, drives.list,
 * files.create for folders) from an in-memory tree, per bearer token: a file is visible to a token only if it is in `acl` ("*" is
 * everyone). Never a real call. Counts what was asked so tests can assert on it (including that no /permissions path was used).
 */
export type FakeFile = { id: string; name: string; mimeType: string; parents: string[]; driveId?: string; trashed?: boolean; modifiedTime?: string; size?: string; acl: string[] | "*"; canAddChildren?: boolean; shortcutTo?: string };
export const FOLDER = "application/vnd.google-apps.folder";
export const SHORTCUT = "application/vnd.google-apps.shortcut";

export function fakeDrive(opts: { latencyMs?: number } = {}) {
  const files = new Map<string, FakeFile>();
  const drives: { id: string; name: string; acl: string[] }[] = [];
  const seen: { method: string; url: string; auth: string | null }[] = [];
  const add = (f: Partial<FakeFile> & { id: string; name: string }) => (files.set(f.id, { mimeType: "text/plain", parents: [], acl: "*", modifiedTime: "2026-12-01T10:00:00.000Z", ...f }), f.id);
  const can = (f: FakeFile, tok: string) => f.acl === "*" || f.acl.includes(tok);
  const view = (f: FakeFile, tok: string) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, driveId: f.driveId, trashed: f.trashed ?? false, modifiedTime: f.modifiedTime, size: f.size, webViewLink: `https://drive.google.com/file/d/${f.id}/view`, shortcutDetails: f.shortcutTo ? { targetId: f.shortcutTo, targetMimeType: files.get(f.shortcutTo)?.mimeType } : undefined, capabilities: { canEdit: can(f, tok), canComment: can(f, tok), canAddChildren: f.mimeType === FOLDER && (f.canAddChildren ?? true) } });
  /** Like Google: only the fields the caller named (top level). */
  const asked = (o: Record<string, unknown>, fields: string | null) => (fields ? Object.fromEntries(Object.entries(o).filter(([k]) => fields.replace(/\([^)]*\)|\/[^,]*/g, "").split(",").includes(k))) : o);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const notFound = () => json({ error: { code: 404, errors: [{ reason: "notFound" }] } }, 404);
  const fetchFake = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const tok = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    seen.push({ method: init?.method ?? "GET", url: url.toString(), auth: new Headers(init?.headers).get("authorization") });
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    const p = url.pathname.replace("/drive/v3", "");
    const q = url.searchParams;
    if (p === "/drives") return json({ drives: drives.filter((d) => d.acl.includes(tok)).map((d) => ({ id: d.id, name: d.name, capabilities: { canAddChildren: true } })) });
    if (p === "/files" && (init?.method ?? "GET") === "POST") {
      const b = JSON.parse(String(init?.body)) as { name: string; mimeType: string; parents: string[] };
      const parent = files.get(b.parents[0]);
      if (!parent || !can(parent, tok)) return notFound();
      const id = `new-${files.size}`;
      add({ id, name: b.name, mimeType: b.mimeType, parents: b.parents, acl: parent.acl, driveId: parent.driveId });
      return json(view(files.get(id)!, tok));
    }
    if (p === "/files") {
      const qs = q.get("q") ?? "";
      const parent = /'([^']+)' in parents/.exec(qs)?.[1];
      const contains = /name contains '((?:[^'\\]|\\.)*)'/.exec(qs)?.[1]?.replace(/\\(.)/g, "$1");
      let rows = [...files.values()].filter((f) => can(f, tok) && !f.trashed);
      if (parent) rows = rows.filter((f) => f.parents.includes(parent === "root" ? `root-${tok}` : parent));
      if (/sharedWithMe = true/.test(qs)) rows = rows.filter((f) => f.parents.length === 0 && f.acl !== "*");
      if (contains !== undefined) rows = rows.filter((f) => f.name.toLowerCase().includes(contains.toLowerCase()));
      if (/mimeType = 'application\/vnd.google-apps.folder'/.test(qs)) rows = rows.filter((f) => f.mimeType === FOLDER);
      rows.sort((a, b) => Number(b.mimeType === FOLDER) - Number(a.mimeType === FOLDER) || a.name.localeCompare(b.name, undefined, { numeric: true }));
      const size = Number(q.get("pageSize") ?? 100);
      const at = Number(q.get("pageToken") ?? 0);
      const page = rows.slice(at, at + size);
      return json({ files: page.map((f) => view(f, tok)), nextPageToken: at + size < rows.length ? String(at + size) : undefined });
    }
    const m = /^\/files\/([^/]+)$/.exec(p);
    if (m) {
      if (m[1] === "root") return json({ id: `root-${tok}`, name: "My Drive", mimeType: FOLDER, parents: [], capabilities: { canAddChildren: true, canEdit: true } });
      const f = files.get(m[1]);
      return f && can(f, tok) ? json(asked(view(f, tok), q.get("fields"))) : notFound();
    }
    return json({ error: { code: 400 } }, 400);
  }) as unknown as typeof fetch;
  return { files, drives, seen, add, fetch: fetchFake };
}
/** deps for the Drive functions: this token, full Drive access, no sleeping. */
export const asPerson = (fake: ReturnType<typeof fakeDrive>, token: string, scopes: readonly string[] = ["https://www.googleapis.com/auth/drive"]) => ({ fetch: fake.fetch, sleep: async () => {}, token: async () => ({ ok: true as const, token }), scopes: async () => scopes });

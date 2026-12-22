/*
 * 7.7 SN-10/11: what every /api/v1 route does after the bearer check. One `serve()` runs the same steps for every route: scope check,
 * body cap and zod validation, idempotency on writes, then the EXISTING server action inside withActor (the token owner, Member view of
 * hidden fields), then the call log. No access rule lives here: pageAccess/requirePage and the actions decide, narrower wins.
 * Answers are apiError bodies only, always Cache-Control: no-store. Structure changes (rename, delete, move, share...) have no route.
 */
import { settleTable } from "../table-work";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { apiError, type ApiErrorCode } from "@/lib/api/errors";
import { requestFingerprint, validIdempotencyKey } from "@/lib/api/fingerprint";
import { OPERATIONS, type OperationName, type Target } from "@/lib/api/scopes";
import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { cleanName, contentDisposition, resolveMime } from "@/lib/files";
import { threadsOf } from "@/lib/threads";
import { uploadLimit } from "../general/upload-limit";
import { addProp, addRow, setCell, updateProp } from "../database-actions";
import { sortOrder } from "@/lib/views/apply";
import { pageAfter } from "./cursor";
import { runView, type TableRow } from "../views";
import { createPage, trashPage, updatePageMeta } from "../actions";
import { appendBlocks, type AppendBlock } from "../collab-append";
import { getRowContext, getVisibleProps } from "../databases";
import { db, schema } from "../db";
import { openFile, requireFile, saveFile } from "../files";
import { normalizeImage } from "../heic";
import { ParseBusy } from "../parse-worker";
import { AppError, requirePage } from "../pages";
import { liveRowOf } from "./live";
import { viewableRowIds } from "../relations";
import { searchWorkspace, type SearchType } from "../search/workspace-search";
import { indexEntity, reindexTable } from "../search/index";
import { commentOp } from "../share-actions";
import { withActor } from "./actor";
import type { ApiAuth } from "./auth";
import { logApiCall } from "./call-log";
import { abandonIdempotent, finishIdempotent, startIdempotent } from "./idempotency";
import { readBody, replaceBlocks } from "./page-body";
import { InputError, querySpec, rowValues } from "./row-input";
import { checkScope, targetOf } from "./scope-check";

type Authed = Extract<ApiAuth, { ok: true }>;
const { pages, databaseProps, pageOrigins, pageDocs, files } = schema;

const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
export const MAX_JSON_BYTES = 1024 * 1024;
const uuid = z.uuid();

/** Thrown by handlers; becomes the one error body. */
export class ApiFail extends Error {
  constructor(public code: ApiErrorCode, message: string, public field: string | null = null, public extra?: Record<string, unknown>) {
    super(message);
  }
}
const fail = (code: ApiErrorCode, message: string, field?: string) => new ApiFail(code, message, field ?? null);
/** The existing actions answer {ok:false,error}; their access failures are caught before (requirePage), so what's left is a refused value. */
function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw fail("VALIDATION", r.error);
  return r.data;
}
const guard = async <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    if (e instanceof AppError) throw fail(e.code === "NOT_FOUND" ? "NOT_FOUND" : e.code === "FORBIDDEN" ? "FORBIDDEN" : e.code === "LIMIT" ? "LIMIT" : e.code === "CONFLICT" ? "CONFLICT" : "VALIDATION", e.message);
    throw e;
  }
};

type Reply = { status?: number; body: unknown } | Response;
export type Ctx = {
  auth: Authed;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any; // validated by the spec's schema
  bytes: Uint8Array;
  contentType: string;
  form: () => Promise<FormData>;
};
type Spec = {
  op: OperationName;
  pattern: string;
  schema?: z.ZodType;
  /** Upload routes read a larger body. */
  upload?: boolean;
  /** The object's table and teamspace, for the scope check. Missing = workspace-level. */
  target?: (c: Ctx) => Promise<Target>;
  run: (c: Ctx) => Promise<Reply>;
};

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
const errReply = (code: ApiErrorCode, message: string, field?: string | null, headers: Record<string, string> = {}, extra?: Record<string, unknown>) => {
  const e = apiError(code, message, field);
  return reply(e.status, { error: { ...e.body.error, ...extra } }, headers);
};

async function log(a: Authed, request: Request, s: { op?: string; pattern: string; ids: string[]; started: number; status: number; code?: string; write: boolean; kind?: string; bytesIn?: number; bytesOut?: number; key?: string; ref?: Record<string, unknown> }) {
  await logApiCall({
    workspaceId: a.token.workspaceId,
    tokenId: a.token.id,
    userId: a.actor.id,
    operation: s.op ?? null,
    method: request.method,
    path: s.pattern,
    statusCode: s.status,
    errorCode: s.code ?? null,
    isWrite: s.write,
    targetType: s.kind ?? null,
    targetIds: s.ids,
    requestBytes: s.bytesIn ?? null,
    responseBytes: s.bytesOut ?? null,
    durationMs: Date.now() - s.started,
    ip: a.ip,
    idempotencyKey: s.key ?? null,
    resultRef: s.ref ?? null,
  });
}

/** The gate's refusal as a Response. */
export const refusal = (a: Extract<ApiAuth, { ok: false }>) => Response.json(a.body, { status: a.status, headers: a.headers });

/** One route call, after authenticateApiRequest. `params` are the URL's dynamic parts (already awaited). */
export async function serve(request: Request, auth: ApiAuth, spec: Spec, params: Record<string, string> = {}): Promise<Response> {
  if (!auth.ok) return refusal(auth);
  const started = Date.now();
  const op = OPERATIONS[spec.op];
  const write = op.mode === "write";
  const ids = Object.values(params);
  const base = { op: spec.op, pattern: spec.pattern, ids, started, write, kind: op.kind };
  let key: string | undefined;
  let idemStarted = false;
  let bytesIn = 0;
  // The call log holds one row per (token, key): only the call that ran the write carries the key (replays, mismatches and failed tries don't).
  let ran = false;
  const done = async (res: Response, code?: string, extra: { bytesOut?: number; ref?: Record<string, unknown> } = {}) => {
    await log(auth, request, { ...base, status: res.status, code, bytesIn, key: ran && res.status < 300 ? key : undefined, ...extra });
    return res;
  };
  const failWith = (code: ApiErrorCode, message: string, field?: string | null, headers?: Record<string, string>) => done(errReply(code, message, field, headers), code);

  try {
    // Read tokens never reach a write, whatever the body says.
    const early = checkScope(auth.token, spec.op, {});
    if (early?.status === 403) return await failWith("FORBIDDEN", early.body.error.message);
    if (Object.values(params).some((p) => !uuid.safeParse(p).success)) return await failWith("NOT_FOUND", "Not found.");

    const query = new URL(request.url).searchParams;
    const contentType = request.headers.get("content-type") ?? "";
    const cap = spec.upload ? (await uploadLimit(auth.token.workspaceId)).bytes + 64 * 1024 : MAX_JSON_BYTES;
    let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(0);
    if (request.method !== "GET") {
      if (Number(request.headers.get("content-length")) > cap) return await failWith("LIMIT", "That request is too large.");
      try {
        bytes = (await cappedBytes(request, cap)) as Uint8Array<ArrayBuffer>;
      } catch (e) {
        if (isTooLarge(e)) return await failWith("LIMIT", "That request is too large.");
        return await failWith("VALIDATION", "The request body couldn't be read.");
      }
      bytesIn = bytes.byteLength;
    }
    let body: unknown = undefined;
    if (spec.schema) {
      let raw: unknown;
      if (!bytes.byteLength) raw = {};
      else {
        if (!/^application\/json\b/i.test(contentType)) return await failWith("VALIDATION", "Send the body as application/json.");
        try {
          raw = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          return await failWith("VALIDATION", "The body isn't valid JSON.");
        }
      }
      const parsed = spec.schema.safeParse(raw);
      if (!parsed.success) {
        const i = parsed.error.issues[0];
        return await failWith("VALIDATION", i?.message ?? "Check the values and try again.", i?.path.join(".") || null);
      }
      body = parsed.data;
    }
    let formCache: Promise<FormData> | null = null;
    const ctx: Ctx = {
      auth, params, query, body, bytes, contentType,
      form: () => (formCache ??= new Response(bytes, { headers: { "content-type": contentType } }).formData()),
    };
    const target = spec.target ? await spec.target(ctx).catch(() => ({}) as Target) : {};
    const refused = checkScope(auth.token, spec.op, target);
    if (refused) return await failWith(refused.body.error.code, refused.body.error.message);

    if (write) {
      const k = request.headers.get("idempotency-key");
      if (k !== null) {
        if (!validIdempotencyKey(k)) return await failWith("VALIDATION", "Idempotency-Key must be 8 to 64 printable characters.", "Idempotency-Key");
        key = k;
        const fp = spec.upload ? createHash("sha256").update(request.method + spec.pattern + JSON.stringify(params)).update(bytes).digest("hex") : requestFingerprint(request.method, spec.pattern + JSON.stringify(params), query, body);
        const st = await startIdempotent(auth.token.id, k, fp);
        if (st.kind === "mismatch") return await failWith("IDEMPOTENCY_MISMATCH", "That Idempotency-Key was used for a different request.");
        if (st.kind === "running") return await failWith("CONFLICT", "The first request with this key is still running. Retry shortly.", null, { "Retry-After": "2" });
        if (st.kind === "replay") return await done(reply(st.status, st.body, { "Idempotent-Replay": "true" }));
        idemStarted = true;
      }
    }

    let out: Reply;
    try {
      out = await withActor(auth.actor, () => spec.run(ctx));
    } catch (e) {
      if (idemStarted) await abandonIdempotent(auth.token.id, key!).catch(() => {});
      if (e instanceof ApiFail) return await done(errReply(e.code, e.message, e.field, {}, e.extra), e.code);
      if (e instanceof InputError) return await failWith("VALIDATION", e.message, e.field);
      if (e instanceof AppError) {
        const f = fail(e.code === "NOT_FOUND" ? "NOT_FOUND" : e.code === "FORBIDDEN" ? "FORBIDDEN" : e.code === "LIMIT" ? "LIMIT" : e.code === "CONFLICT" ? "CONFLICT" : "VALIDATION", e.message);
        return await failWith(f.code, f.message);
      }
      if (e instanceof z.ZodError) return await failWith("VALIDATION", e.issues[0]?.message ?? "Check the values and try again.");
      console.error("[api/v1]", spec.pattern, (e as Error).message);
      return await failWith("INTERNAL", "Something went wrong.");
    }
    if (out instanceof Response) {
      if (idemStarted) await abandonIdempotent(auth.token.id, key!).catch(() => {});
      const h = new Headers(out.headers);
      for (const [n, v] of Object.entries(NO_STORE)) h.set(n, v);
      return await done(new Response(out.body, { status: out.status, headers: h }), undefined, { bytesOut: Number(h.get("content-length")) || undefined });
    }
    const status = out.status ?? 200;
    ran = true;
    if (idemStarted) {
      if (status < 300) await finishIdempotent(auth.token.id, key!, status, out.body);
      else await abandonIdempotent(auth.token.id, key!).catch(() => {});
    }
    const made = (out.body as { id?: unknown } | null)?.id;
    return await done(reply(status, out.body), undefined, { ref: write && typeof made === "string" ? { id: made } : undefined, bytesOut: JSON.stringify(out.body).length });
  } catch (e) {
    console.error("[api/v1]", spec.pattern, (e as Error).message);
    return await failWith("INTERNAL", "Something went wrong.");
  }
}

/** For methods a route doesn't offer: 405 after the gate, so nobody learns routes without a token. */
export async function methodNotAllowed(request: Request, auth: ApiAuth, allow: string, pattern: string): Promise<Response> {
  if (!auth.ok) return refusal(auth);
  const e = apiError("METHOD_NOT_ALLOWED", "This route doesn't offer that method. Structure changes stay in the app.");
  await log(auth, request, { pattern, ids: [], started: Date.now(), status: e.status, code: "METHOD_NOT_ALLOWED", write: request.method !== "GET" && request.method !== "HEAD" });
  return reply(e.status, e.body, { Allow: allow });
}

/* ----------------------------- helpers ----------------------------- */

const inScope = (a: Authed, t: Target) => checkScope(a.token, "getPage", t) === null;
const today = () => new Date().toISOString().slice(0, 10);

/** page_origins: where a page or row came from (source 'api', the token). */
async function recordOrigin(a: Authed, pageId: string) {
  await db.insert(pageOrigins).values({ pageId, source: "api", sourceId: a.token.id, createdOn: today() }).onConflictDoNothing();
}
/** Search catches up through its own loop; this only brings it forward. Never fails the call. */
const reindex = (type: "page" | "row" | "file", id: string) => indexEntity(type, id).catch(() => {});

async function liveTable(a: Authed, id: string, need: "view" | "edit" = "view") {
  const p = await requirePage(a.actor, id, need);
  if (p.kind !== "database" || p.deletedAt) throw fail("NOT_FOUND", "Not found.");
  return p;
}
const liveRow = (a: Authed, id: string, need: "view" | "edit" = "view") => liveRowOf(a.actor, id, need);
async function livePage(a: Authed, id: string, need: "view" | "edit" | "comment" = "view") {
  const p = await requirePage(a.actor, id, need);
  if (p.deletedAt) throw fail("NOT_FOUND", "Not found.");
  return p;
}
const pageTarget = (c: Ctx) => targetOf(c.auth.token.workspaceId, c.params.id);

type FieldOut = { id: string; name: string; type: string; description: string | null; options: unknown };
const fieldOut = (p: { id: string; name: string; type: string; description: string | null; options: unknown }): FieldOut => ({ id: p.id, name: p.name, type: p.type, description: p.description, options: p.options });
const rowOut = (r: { id: string; title: string; props: Record<string, unknown>; computed?: Record<string, unknown>; meta: { createdAt: string; editedAt: string | null; number?: number | null } }) => ({
  id: r.id, title: r.title, properties: r.props, computed: r.computed ?? {}, createdAt: r.meta.createdAt, editedAt: r.meta.editedAt, number: r.meta.number ?? null,
});

/** The write's values by field id, resolved against the fields the token owner may see (the Member view). */
const resolveValues = async (a: Authed, tableId: string, body: { title?: string; properties: Record<string, unknown> }) => rowValues(await getVisibleProps(a.actor, tableId), body.properties, body.title);

/* ----------------------------- schemas ----------------------------- */

/** Keys are a field id or its exact name (server/api/row-input.ts). */
const cells = z.record(z.string().max(200), z.unknown());
export const schemas = {
  createRow: z.object({ title: z.string().max(500).optional(), properties: cells.default({}) }).strict(),
  updateRow: z.object({ title: z.string().max(500).optional(), properties: cells.default({}) }).strict().refine((b) => b.title !== undefined || Object.keys(b.properties).length > 0, "Send a title or at least one property."),
  createField: z.object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person"]),
    description: z.string().max(500).optional(),
  }).strict(),
  addOption: z.object({ name: z.string().trim().min(1).max(100), color: z.enum(["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple", "orange"]).optional(), group: z.enum(["todo", "in_progress", "complete"]).optional() }).strict(),
  createPage: z.object({ title: z.string().max(500).default(""), teamspaceId: uuid.optional(), parentId: uuid.optional() }).strict().refine((b) => b.teamspaceId || b.parentId, "Say where: teamspaceId or parentId."),
  blocks: z.object({ blocks: z.array(blockSchema()).min(1).max(200) }).strict(),
  replaceBlocks: z.object({ blocks: z.array(blockSchema({ id: z.uuid().optional() })).min(1).max(200).refine(uniqueIds, "Block ids must be different."), baseVersion: z.string().min(1).max(64) }).strict(),
  thread: z.object({ text: z.string().trim().min(1).max(5000), blockId: z.string().max(64).optional() }).strict(),
  comment: z.object({ pageId: uuid, text: z.string().trim().min(1).max(5000) }).strict(),
};

/** Plain text blocks only: no links, media or embeds can be planted through the API. */
function blockSchema(extra: { id?: z.ZodType<string | undefined> } = {}): z.ZodType<AppendBlock> {
  const text = z.string().max(10_000);
  const kid: z.ZodType<AppendBlock> = z.lazy(() => item);
  const item: z.ZodType<AppendBlock> = z.union([
    z.object({ ...extra, type: z.enum(["paragraph", "bulletListItem", "quote", "toggleListItem"]), text, children: z.array(kid).max(50).optional() }).strict(),
    z.object({ ...extra, type: z.literal("checkListItem"), text, checked: z.boolean().optional(), children: z.array(kid).max(50).optional() }).strict(),
    z.object({ ...extra, type: z.literal("heading"), text, level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(), children: z.array(kid).max(50).optional() }).strict(),
    z.object({ ...extra, type: z.literal("divider") }).strict(),
  ]) as never;
  return item;
}

function uniqueIds(blocks: AppendBlock[]): boolean {
  const ids: string[] = [];
  const walk = (list: AppendBlock[]) => list.forEach((b) => ((b as { id?: string }).id && ids.push((b as { id?: string }).id!), "children" in b && b.children && walk(b.children)));
  walk(blocks);
  return new Set(ids).size === ids.length;
}

const paged = (q: URLSearchParams) => ({ limit: Math.min(Math.max(Number(q.get("limit")) || 100, 1), 200), cursor: q.get("cursor") });

/* ----------------------------- the routes ----------------------------- */

export const R = {
  me: {
    op: "me", pattern: "/api/v1/me",
    run: async ({ auth }) => ({
      body: { user: { id: auth.actor.id, name: auth.actor.name, email: auth.actor.email }, workspaceId: auth.token.workspaceId, token: { id: auth.token.id, name: auth.token.name, mode: auth.token.mode, scopes: auth.token.scopes } },
    }),
  },

  search: {
    op: "searchWorkspace", pattern: "/api/v1/search",
    run: async ({ auth, query }) => {
      const q = (query.get("q") ?? "").trim();
      if (!q) throw fail("VALIDATION", "Send a search in q.", "q");
      if (q.length > 200) throw fail("VALIDATION", "That search is too long.", "q");
      const types = (query.get("type") ?? "").split(",").filter(Boolean);
      if (types.some((t) => !["page", "row", "file"].includes(t))) throw fail("VALIDATION", "type is page, row or file.", "type");
      const ts = query.get("teamspaceId");
      if (ts && !uuid.safeParse(ts).success) throw fail("VALIDATION", "teamspaceId isn't valid.", "teamspaceId");
      const limit = Math.min(Math.max(Number(query.get("limit")) || 20, 1), 50);
      const r = await searchWorkspace(auth.actor, q, { types: (types.length ? types : ["page", "row", "file"]) as SearchType[], teamspaceId: ts ?? undefined, limit, cursor: query.get("cursor"), meetings: false });
      // Results shown are the ones this token's scope reaches (the owner's access was applied by the search).
      const items = r.items.filter((i) => inScope(auth, { tableId: i.tableId, teamspaceId: i.teamspaceId }));
      return { body: { items: items.map((i) => ({ type: i.type, id: i.id, pageId: i.pageId, title: i.title, teamspaceId: i.teamspaceId, tableId: i.tableId, editedAt: i.editedAt, snippet: i.snippet.text })), nextCursor: r.nextCursor } };
    },
  },

  listTables: {
    op: "listTables", pattern: "/api/v1/tables",
    run: async ({ auth }) => {
      const all = await db.select({ id: pages.id, title: pages.title, teamspaceId: pages.teamspaceId, parentId: pages.parentId, accessRestricted: pages.accessRestricted }).from(pages).where(and(eq(pages.workspaceId, auth.token.workspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt)));
      const rows = all.filter((t) => inScope(auth, { tableId: t.id, teamspaceId: t.teamspaceId }));
      const ok = await viewableRowIds(auth.actor, rows);
      return { body: { items: rows.filter((t) => ok.has(t.id)).map((t) => ({ id: t.id, title: t.title, teamspaceId: t.teamspaceId })) } };
    },
  },

  getTable: {
    op: "getTable", pattern: "/api/v1/tables/{id}", target: pageTarget,
    run: async (c) => {
      const t = await liveTable(c.auth, c.params.id);
      return { body: { id: t.id, title: t.title, teamspaceId: t.teamspaceId, fields: (await getVisibleProps(c.auth.actor, t.id)).map(fieldOut) } };
    },
  },

  queryRows: {
    op: "queryRows", pattern: "/api/v1/tables/{id}/rows", target: pageTarget,
    run: async (c) => {
      const t = await liveTable(c.auth, c.params.id);
      const { limit, cursor } = paged(c.query);
      const search = c.query.get("search") ?? "";
      if (search.length > 200) throw fail("VALIDATION", "That search is too long.", "search");
      // The views engine, over only the fields this person sees: a hidden value is never filtered, sorted or searched.
      const props = await getVisibleProps(c.auth.actor, t.id);
      const spec = querySpec(props, c.query.get("filter"), c.query.get("sort"));
      const positions = new Map((await db.select({ id: schema.pages.id, position: schema.pages.position }).from(schema.pages).where(and(eq(schema.pages.parentId, t.id), isNull(schema.pages.deletedAt)))).map((r) => [r.id, r.position]));
      let found = null as ReturnType<typeof pageAfter<TableRow>>;
      await settleTable(t.id); // no half-converted values
      await runView(c.auth.actor, t.id, spec, {
        search,
        ordered: (rows, ctx, all) => {
          const order = sortOrder(props, spec.sorts, ctx);
          found = pageAfter<TableRow>({ rows: rows as TableRow[], all: all as TableRow[], keys: order.keys, compare: order.compare, position: (id) => positions.get(id) ?? "", sorts: spec.sorts, cursor, limit });
        },
      });
      if (!found) throw fail("VALIDATION", "That cursor isn't valid.", "cursor");
      return { body: { fields: props.map(fieldOut), items: found.rows.map((r) => rowOut(r as never)), nextCursor: found.nextCursor } };
    },
  },

  createRow: {
    op: "createRow", pattern: "/api/v1/tables/{id}/rows", schema: schemas.createRow, target: pageTarget,
    run: async (c) => {
      const t = await liveTable(c.auth, c.params.id, "edit");
      const values = await resolveValues(c.auth, t.id, c.body);
      const rowId = must(await addRow(t.id));
      try {
        if (values.title) must(await updatePageMeta(rowId, { title: values.title }));
        for (const [pid, v] of Object.entries(values.cells)) must(await setCell(rowId, pid, v));
      } catch (e) {
        await trashPage(rowId).catch(() => {}); // no half-filled row is left behind
        throw e;
      }
      await recordOrigin(c.auth, rowId);
      await reindex("row", rowId);
      return { status: 201, body: { id: rowId } };
    },
  },

  getRow: {
    op: "getRow", pattern: "/api/v1/rows/{id}", target: pageTarget,
    run: async (c) => {
      const p = await liveRow(c.auth, c.params.id);
      if (p.parentId) await settleTable(p.parentId);
      const ctx = await getRowContext(c.auth.actor, { id: p.id, parentId: p.parentId, props: p.props });
      if (!ctx) throw fail("NOT_FOUND", "Not found.");
      return { body: { id: p.id, tableId: ctx.database.id, title: p.title, properties: ctx.values, computed: ctx.computed, createdAt: ctx.meta?.createdAt ?? null, editedAt: ctx.meta?.editedAt ?? null } };
    },
  },

  updateRow: {
    op: "updateRowCells", pattern: "/api/v1/rows/{id}", schema: schemas.updateRow, target: pageTarget,
    run: async (c) => {
      const p = await liveRow(c.auth, c.params.id, "edit");
      const values = await resolveValues(c.auth, p.parentId!, c.body);
      if (values.title !== undefined) must(await updatePageMeta(p.id, { title: values.title }));
      for (const [pid, v] of Object.entries(values.cells)) must(await setCell(p.id, pid, v));
      await reindex("row", p.id);
      return { body: { id: p.id } };
    },
  },

  createField: {
    op: "createField", pattern: "/api/v1/tables/{id}/fields", schema: schemas.createField, target: pageTarget,
    run: async (c) => {
      const t = await liveTable(c.auth, c.params.id, "edit");
      const id = must(await addProp(t.id, { name: c.body.name, type: c.body.type, description: c.body.description ?? null }));
      await reindexTable(t.id).catch(() => {});
      return { status: 201, body: { id } };
    },
  },

  addOption: {
    op: "addFieldOption", pattern: "/api/v1/fields/{id}/options", schema: schemas.addOption,
    target: async (c) => {
      const [f] = await db.select({ t: databaseProps.databasePageId }).from(databaseProps).where(eq(databaseProps.id, c.params.id));
      return f ? targetOf(c.auth.token.workspaceId, f.t) : {};
    },
    run: async (c) => {
      const [f] = await db.select({ t: databaseProps.databasePageId }).from(databaseProps).where(eq(databaseProps.id, c.params.id));
      if (!f) throw fail("NOT_FOUND", "Not found.");
      const t = await liveTable(c.auth, f.t, "edit");
      const prop = (await getVisibleProps(c.auth.actor, t.id)).find((p) => p.id === c.params.id);
      if (!prop) throw fail("NOT_FOUND", "Not found.");
      if (!["select", "multi_select", "status"].includes(prop.type)) throw fail("VALIDATION", "Only select, multi-select and status fields have options.");
      if (prop.options.some((o) => o.name.toLowerCase() === c.body.name.toLowerCase())) throw fail("CONFLICT", "That option already exists.", "name");
      const id = randomUUID();
      const next = [...prop.options, { id, name: c.body.name, color: c.body.color ?? "gray", ...(prop.type === "status" ? { group: c.body.group ?? "todo" } : {}) }];
      must(await updateProp(prop.id, { options: next as never }));
      await reindexTable(t.id).catch(() => {});
      return { status: 201, body: { id } };
    },
  },

  getPage: {
    op: "getPage", pattern: "/api/v1/pages/{id}", target: pageTarget,
    run: async (c) => {
      const p = await livePage(c.auth, c.params.id);
      return { body: { id: p.id, title: p.title, kind: p.kind, iconEmoji: p.iconEmoji, parentId: p.parentId, teamspaceId: p.teamspaceId, createdAt: p.createdAt, updatedAt: p.updatedAt, ...(p.kind === "database" ? {} : await readBody(c.auth.actor, p.id)) } };
    },
  },

  listThreads: {
    op: "getPage", pattern: "/api/v1/pages/{id}/threads", target: pageTarget,
    run: async (c) => {
      const p = await livePage(c.auth, c.params.id);
      const [doc] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, p.id));
      return { body: { items: threadsOf(doc?.state).map((t) => ({ id: t.id, resolved: t.resolved, createdAt: t.createdAt, blockId: t.metadata?.blockId ?? null, comments: t.comments })) } };
    },
  },

  createPage: {
    op: "createPage", pattern: "/api/v1/pages", schema: schemas.createPage,
    target: async (c) => (c.body.parentId ? targetOf(c.auth.token.workspaceId, c.body.parentId) : { teamspaceId: c.body.teamspaceId }),
    run: async (c) => {
      const id = must(await createPage({ title: c.body.title, parentId: c.body.parentId ?? null, teamspaceId: c.body.parentId ? null : c.body.teamspaceId }));
      await recordOrigin(c.auth, id);
      await reindex(c.body.parentId ? "row" : "page", id);
      return { status: 201, body: { id } };
    },
  },

  saveBlocks: {
    op: "saveBlocks", pattern: "/api/v1/pages/{id}/blocks", schema: schemas.blocks, target: pageTarget,
    run: async (c) => {
      const p = await livePage(c.auth, c.params.id, "edit");
      if (p.kind === "database") throw fail("VALIDATION", "That page is a table. Add rows instead.");
      try {
        await appendBlocks(p.id, c.body.blocks); // appends; the body is never replaced through the API
      } catch (e) {
        if (e instanceof AppError) throw e; // locked
        throw fail("CONFLICT", (e as Error).message || "The page couldn't be reached for saving. Try again.");
      }
      await reindex(p.parentId ? "row" : "page", p.id);
      return { status: 201, body: { id: p.id, appended: c.body.blocks.length } };
    },
  },

  replaceBlocks: {
    op: "saveBlocks", pattern: "/api/v1/pages/{id}/blocks", schema: schemas.replaceBlocks, target: pageTarget,
    run: async (c) => {
      const p = await livePage(c.auth, c.params.id, "edit");
      if (p.kind === "database") throw fail("VALIDATION", "That page is a table. Add rows instead.");
      const r = await replaceBlocks(p.id, c.body.blocks, c.body.baseVersion).catch((e) => {
        if (e instanceof AppError) throw e; // locked
        throw fail("CONFLICT", (e as Error).message || "The page couldn't be reached for saving. Try again.");
      });
      if (!r.ok) {
        if (r.unsupported.length) throw new ApiFail("VALIDATION", `This page holds content the API can't write, so replacing it would lose it: ${r.unsupported.join(", ")}. Add blocks with POST instead.`, "blocks", { unsupported: r.unsupported });
        throw new ApiFail("CONFLICT", "The page changed since that version. Read it again.", "baseVersion", { currentVersion: r.version });
      }
      await reindex(p.parentId ? "row" : "page", p.id);
      return { body: { id: p.id, version: r.version } };
    },
  },

  createThread: {
    op: "createCommentThread", pattern: "/api/v1/pages/{id}/threads", schema: schemas.thread, target: pageTarget,
    run: async (c) => {
      const p = await livePage(c.auth, c.params.id, "comment");
      const data = must(await commentOp(p.id, { op: "createThread", body: textBody(c.body.text), metadata: c.body.blockId ? { blockId: c.body.blockId } : { page: true } })) as { id?: string; comments?: { id: string }[] } | null;
      return { status: 201, body: { id: data?.id ?? null, commentId: data?.comments?.[0]?.id ?? null } };
    },
  },

  addComment: {
    op: "addComment", pattern: "/api/v1/threads/{id}/comments", schema: schemas.comment,
    target: (c) => targetOf(c.auth.token.workspaceId, c.body.pageId),
    run: async (c) => {
      const p = await livePage(c.auth, c.body.pageId, "comment");
      const [doc] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, p.id));
      if (!threadsOf(doc?.state).some((t) => t.id === c.params.id)) throw fail("NOT_FOUND", "Not found.");
      const data = must(await commentOp(p.id, { op: "addComment", threadId: c.params.id, body: textBody(c.body.text) })) as { id?: string } | null;
      return { status: 201, body: { id: data?.id ?? null } };
    },
  },

  uploadFile: {
    op: "uploadFile", pattern: "/api/v1/files", upload: true,
    target: async (c) => {
      const pid = (await c.form()).get("pageId");
      return typeof pid === "string" && uuid.safeParse(pid).success ? targetOf(c.auth.token.workspaceId, pid) : {};
    },
    run: async (c) => {
      let form: FormData;
      try {
        form = await c.form();
      } catch {
        throw fail("VALIDATION", "Send the file as multipart/form-data.");
      }
      const file = form.get("file");
      const pid = uuid.safeParse(form.get("pageId"));
      if (!pid.success) throw fail("VALIDATION", "Send the page in pageId.", "pageId");
      if (!(file instanceof File)) throw fail("VALIDATION", "Choose a file to upload.", "file");
      if (file.size === 0) throw fail("VALIDATION", "This file is empty.", "file");
      const limit = await uploadLimit(c.auth.token.workspaceId);
      if (file.size > limit.bytes) throw fail("LIMIT", `Files can be up to ${limit.mb} MB.`, "file");
      await livePage(c.auth, pid.data, "edit");
      const raw = new Uint8Array(await file.arrayBuffer());
      const upload = await normalizeImage({ bytes: raw, name: cleanName(file.name), mime: resolveMime(raw, file.type) }, { org: c.auth.token.workspaceId }).catch((e) => {
        if (e instanceof ParseBusy) throw fail("RATE_LIMITED", e.message, "file");
        return null;
      });
      if (!upload) throw fail("VALIDATION", "Couldn't read this photo.", "file");
      const row = await guard(() => saveFile(c.auth.actor, { ...upload, pageId: pid.data }));
      await reindex("file", row.id);
      return { status: 201, body: { id: row.id, name: row.name, size: row.size, mime: row.mime, pageId: pid.data } };
    },
  },

  getFile: {
    op: "getFile", pattern: "/api/v1/files/{id}",
    target: async (c) => {
      const [f] = await db.select({ pageId: files.pageId, ws: files.workspaceId }).from(files).where(eq(files.id, c.params.id));
      return f?.pageId && f.ws === c.auth.token.workspaceId ? targetOf(f.ws, f.pageId) : {};
    },
    run: async (c) => {
      const f = await guard(() => requireFile(c.auth.actor, c.params.id));
      const opened = await openFile(f.storageKey);
      if (!opened) throw fail("NOT_FOUND", "Not found.");
      return new Response(opened.stream(), { headers: { "Content-Type": f.mime, "Content-Length": String(opened.size), "Content-Disposition": contentDisposition(f.mime, f.name) } });
    },
  },
} satisfies Record<string, Spec>;

/** Comment body blocks from plain text, one paragraph per line. */
const textBody = (text: string) =>
  text.split("\n").map((line) => ({ id: randomUUID(), type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: line ? [{ type: "text", text: line, styles: {} }] : [], children: [] }));

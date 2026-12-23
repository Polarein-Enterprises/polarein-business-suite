/*
 * 7.7 SN-10/11: the OpenAPI 3.1 document for the API reference page (phase 9c). Built from the same operation table and zod schemas the
 * routes use, so the page can't drift from the code. Bodies are zod -> JSON Schema; no server access.
 */
import { z } from "zod";
import { API_ERRORS } from "@/lib/api/errors";
import { OPERATIONS, type OperationName } from "@/lib/api/scopes";
import { schemas } from "./services";

type Route = { method: "get" | "post" | "put" | "patch"; path: string; op: OperationName; summary: string; body?: z.ZodType; query?: string[]; upload?: boolean };

export const ROUTES: Route[] = [
  { method: "get", path: "/me", op: "me", summary: "The token owner and the token's scopes" },
  { method: "get", path: "/openapi.json", op: "openapi", summary: "This description of the API" },
  { method: "get", path: "/search", op: "searchWorkspace", summary: "Search pages, rows and files the token reaches", query: ["q", "type", "teamspaceId", "limit", "cursor"] },
  { method: "get", path: "/tables", op: "listTables", summary: "Tables in scope" },
  { method: "get", path: "/tables/{id}", op: "getTable", summary: "A table and its fields" },
  { method: "get", path: "/tables/{id}/rows", op: "queryRows", summary: "A table's rows. filter and sort are JSON; fields by id or name. The cursor keeps the last row's place, so paging goes on when rows change or are deleted; a row whose sort value changes moves with it (read again if it moved later, not read in this walk if it moved earlier)", query: ["filter", "sort", "search", "limit", "cursor"] },
  { method: "post", path: "/tables/{id}/rows", op: "createRow", summary: "Add a row", body: schemas.createRow },
  { method: "get", path: "/rows/{id}", op: "getRow", summary: "One row" },
  { method: "patch", path: "/rows/{id}", op: "updateRowCells", summary: "Change a row's title or cells", body: schemas.updateRow },
  { method: "post", path: "/tables/{id}/fields", op: "createField", summary: "Add a field", body: schemas.createField },
  { method: "post", path: "/fields/{id}/options", op: "addFieldOption", summary: "Add an option to a select, multi-select or status field", body: schemas.addOption },
  { method: "get", path: "/pages/{id}", op: "getPage", summary: "A page's details" },
  { method: "post", path: "/pages", op: "createPage", summary: "Create a page", body: schemas.createPage },
  { method: "post", path: "/pages/{id}/blocks", op: "saveBlocks", summary: "Append text blocks to a page", body: schemas.blocks },
  { method: "put", path: "/pages/{id}/blocks", op: "saveBlocks", summary: "Replace a page's body. Send the version from GET /pages/{id} as baseVersion. Refused (422) when the page holds content the API can't write", body: schemas.replaceBlocks },
  { method: "get", path: "/pages/{id}/threads", op: "getPage", summary: "A page's comment threads" },
  { method: "post", path: "/pages/{id}/threads", op: "createCommentThread", summary: "Start a comment thread", body: schemas.thread },
  { method: "post", path: "/threads/{id}/comments", op: "addComment", summary: "Reply in a thread (send the thread's pageId)", body: schemas.comment },
  { method: "post", path: "/files", op: "uploadFile", summary: "Upload a file to a page (multipart: file, pageId; up to 25 MB)", upload: true },
  { method: "get", path: "/files/{id}", op: "getFile", summary: "Download a file" },
];

const errorSchema = { type: "object", properties: { error: { type: "object", properties: { code: { enum: Object.keys(API_ERRORS) }, message: { type: "string" }, field: { type: ["string", "null"] } } } } };

export function openApiDocument(serverUrl = "") {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of ROUTES) {
    const op = OPERATIONS[r.op];
    const params = [
      ...(r.path.includes("{id}") ? [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }] : []),
      ...(r.query ?? []).map((name) => ({ name, in: "query", schema: { type: "string" } })),
      ...(op.mode === "write" ? [{ name: "Idempotency-Key", in: "header", description: "8 to 64 printable characters. A retry with the same key and body replays the first answer.", schema: { type: "string" } }] : []),
    ];
    (paths[r.path] ??= {})[r.method] = {
      operationId: `${r.op}_${r.method}`,
      summary: r.summary,
      description: op.mode === "write" ? "Needs a read and write token." : "Works with a read token.",
      "x-pbs-operation": r.op,
      parameters: params,
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: z.toJSONSchema(r.body) } } } } : {}),
      ...(r.upload ? { requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", required: ["file", "pageId"], properties: { file: { type: "string", format: "binary" }, pageId: { type: "string", format: "uuid" } } } } } } } : {}),
      responses: { [op.mode === "write" && r.method !== "put" ? "201" : "200"]: { description: "Done" }, default: { description: "An error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
      security: [{ bearer: [] }],
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "PBS API", version: "1", description: "Runs as the token's owner, narrowed to the Member view. Structure changes (rename, delete, move, share) stay in the app and answer 405." },
    servers: [{ url: `${serverUrl}/api/v1` }],
    paths,
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: { Error: errorSchema } },
  };
}

// Deny by default: an operation not in OPERATIONS does not exist. "Structure changes stay in the app":
// rename, retype, delete, move, share, restore, tags, templates, views, forms, meetings, settings,
// tokens and Google operations have no entry, so they can never be authorised.
export type Op = { mode: "read" | "write"; kind: "table" | "row" | "page" | "thread" | "file" | "workspace" };

export const OPERATIONS = {
  me: { mode: "read", kind: "workspace" },
  openapi: { mode: "read", kind: "workspace" },
  searchWorkspace: { mode: "read", kind: "workspace" },
  listTables: { mode: "read", kind: "workspace" },
  getTable: { mode: "read", kind: "table" },
  queryRows: { mode: "read", kind: "table" },
  getRow: { mode: "read", kind: "row" },
  createRow: { mode: "write", kind: "table" },
  updateRowCells: { mode: "write", kind: "row" },
  createField: { mode: "write", kind: "table" },
  addFieldOption: { mode: "write", kind: "table" },
  getPage: { mode: "read", kind: "page" },
  createPage: { mode: "write", kind: "page" },
  saveBlocks: { mode: "write", kind: "page" },
  createCommentThread: { mode: "write", kind: "page" },
  addComment: { mode: "write", kind: "thread" },
  uploadFile: { mode: "write", kind: "page" },
  getFile: { mode: "read", kind: "file" },
} as const satisfies Record<string, Op>;
export type OperationName = keyof typeof OPERATIONS;

export type TokenScope = { type: "table"; id: string } | { type: "teamspace"; id: string };
/** Resolved by the server before the check: the object's table (rows, row pages, tables) and teamspace. */
export type Target = { tableId?: string | null; teamspaceId?: string | null };
export type ScopeVerdict = "ok" | "forbidden" | "not_found";

/**
 * Scope check only (the owner's own access is checked afterwards, narrower wins).
 * Unknown operation or out-of-scope object -> not_found (scope can't be probed); a write op on a
 * read token -> forbidden. Workspace-level ops need no target but a token with no scope reaches nothing.
 */
export function authorizeScope(token: { mode: "read" | "write" | "read_write" | "readwrite" | string; scopes: TokenScope[] }, operation: string, target: Target = {}): ScopeVerdict {
  if (!Object.hasOwn(OPERATIONS, operation)) return "not_found";
  const op: Op = OPERATIONS[operation as OperationName];
  if (token.scopes.length === 0) return "not_found";
  if (op.mode === "write" && token.mode === "read") return "forbidden";
  if (op.mode === "write" && token.mode !== "read" && token.mode !== "write" && token.mode !== "read_write" && token.mode !== "readwrite") return "forbidden";
  if (op.kind === "workspace") return "ok"; // results are filtered to scope by the caller
  const covered = token.scopes.some((s) => (s.type === "table" ? !!target.tableId && s.id === target.tableId : !!target.teamspaceId && s.id === target.teamspaceId));
  return covered ? "ok" : "not_found";
}

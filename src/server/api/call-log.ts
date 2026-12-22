import { db, schema } from "../db";

export type ApiCallEntry = {
  workspaceId: string;
  source?: "api" | "mcp";
  tokenId?: string | null;
  grantId?: string | null;
  userId?: string | null;
  operation?: string | null;
  method?: string | null;
  path?: string | null; // route pattern or path without the query string
  statusCode: number;
  errorCode?: string | null;
  isWrite?: boolean;
  targetType?: string | null;
  targetIds?: string[];
  requestBytes?: number | null;
  responseBytes?: number | null;
  durationMs?: number | null;
  ip?: string | null;
  idempotencyKey?: string | null;
  resultRef?: Record<string, unknown> | null;
};

/** One row per call, refused calls included. No bodies, arguments, cell values or headers: the type has nowhere to put them. Never throws. */
export async function logApiCall(e: ApiCallEntry): Promise<void> {
  try {
    await db.insert(schema.apiCallLog).values({
      workspaceId: e.workspaceId,
      source: e.source ?? "api",
      tokenId: e.tokenId ?? null,
      grantId: e.grantId ?? null,
      userId: e.userId ?? null,
      operation: e.operation ?? null,
      method: e.method ?? null,
      path: e.path?.split("?")[0].slice(0, 300) ?? null,
      statusCode: e.statusCode,
      errorCode: e.errorCode ?? null,
      isWrite: e.isWrite ?? false,
      targetType: e.targetType ?? null,
      targetIds: (e.targetIds ?? []).slice(0, 50),
      requestBytes: e.requestBytes ?? null,
      responseBytes: e.responseBytes ?? null,
      durationMs: e.durationMs ?? null,
      ip: e.ip ?? null,
      idempotencyKey: e.idempotencyKey ?? null,
      resultRef: e.resultRef ?? null,
    });
  } catch (err) {
    console.error("[api-call-log]", (err as Error).message);
  }
}

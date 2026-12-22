// The one error body of /api/v1: {"error":{"code","message","field"}}.
export const API_ERRORS = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  LIMIT: 413,
  VALIDATION: 422,
  IDEMPOTENCY_MISMATCH: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
} as const;
export type ApiErrorCode = keyof typeof API_ERRORS;
export type ApiErrorBody = { error: { code: ApiErrorCode; message: string; field: string | null } };

export function apiError(code: ApiErrorCode, message: string, field?: string | null): { status: number; body: ApiErrorBody } {
  return { status: API_ERRORS[code], body: { error: { code, message, field: field ?? null } } };
}

/** Unknown, revoked, paused and expired tokens must be indistinguishable. */
export const unauthenticated = () => apiError("UNAUTHENTICATED", "That token isn't valid.");
export const notFound = () => apiError("NOT_FOUND", "Not found.");

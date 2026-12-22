import { createHash } from "node:crypto";

/** JSON with object keys sorted, so key order never changes the fingerprint. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** What an Idempotency-Key is tied to: method, path, sorted query and the canonical body. */
export function requestFingerprint(method: string, path: string, query: Record<string, string> | URLSearchParams | undefined, body: unknown): string {
  const q = query instanceof URLSearchParams ? [...query.entries()] : Object.entries(query ?? {});
  q.sort(([a, x], [b, y]) => (a === b ? x.localeCompare(y) : a.localeCompare(b)));
  return createHash("sha256").update([method.toUpperCase(), path, JSON.stringify(q), canonicalJson(body ?? null)].join("\n")).digest("hex");
}

/** Idempotency-Key header: 8 to 64 printable characters. */
export const validIdempotencyKey = (k: unknown): k is string => typeof k === "string" && /^[\x21-\x7e]{8,64}$/.test(k);

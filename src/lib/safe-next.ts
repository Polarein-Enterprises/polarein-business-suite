/** `?next=` after sign-in: a same-origin relative path only ("/a?b=c"). Anything else (scheme, "//", backslash, control characters, too long) is ignored. */
export function safeNext(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  return /^\/(?![/\\])[^\\\x00-\x20\x7f]*$/.test(v) ? v : null;
}

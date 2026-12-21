/*
 * One rule for every signing/encryption secret (APP_SECRET, COLLAB_SECRET): at least 32 characters and not the
 * "change-me-…" placeholder from .env.example. No "server-only" import: server/collab.ts and the node:tests load it.
 */
export const MIN_SECRET_LENGTH = 32;

/** Why this secret can't be used, or null when it is fine. */
export function weakSecretReason(secret: string | null | undefined): string | null {
  if (!secret) return "is not set";
  if (secret.length < MIN_SECRET_LENGTH) return `is shorter than ${MIN_SECRET_LENGTH} characters`;
  if (secret.toLowerCase().startsWith("change-me")) return 'is still the "change-me" placeholder';
  return null;
}

export const isStrongSecret = (secret: string | null | undefined) => weakSecretReason(secret) === null;

/** Throws a message an operator can act on when `secret` (named `name`) is weak. */
export function assertStrongSecret(name: string, secret: string | null | undefined): string {
  const why = weakSecretReason(secret);
  if (why) throw new Error(`${name} ${why}. Generate one with: openssl rand -hex 32`);
  return secret as string;
}

/*
 * 7.8 GP-3/GP-6: the firm's Google domain (decision Q11: optional, off when empty, limits new
 * member/admin/owner invitations only, never existing sign-ins). Pure; client-safe.
 */

/** Characters that have no place in a name shown in mail: controls, zero-width space and bidi overrides. ZWJ/ZWNJ stay (Indic names). */
export const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

// ASCII only, matched before lower-casing (so a Kelvin sign cannot fold into "k").
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;

/** "@Polarein.com " becomes "polarein.com". Null when it is not a plain host name with a dot. */
export function cleanDomain(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 300) return null;
  const d = input.trim().replace(/^@/, "");
  return DOMAIN_RE.test(d) ? d.toLowerCase() : null;
}

/** The part after the only "@", lower-cased. Null for anything else, so lookalikes never compare equal. */
export function emailDomain(email: unknown): string | null {
  if (typeof email !== "string" || email.length > 254) return null;
  const parts = email.split("@");
  return parts.length === 2 && parts[0] && !/[\s<>]/.test(email) && DOMAIN_RE.test(parts[1]) ? parts[1].toLowerCase() : null;
}

/**
 * May this address be invited with this role? Exact domain match: no subdomains. Guests (clients) are never
 * limited. An empty setting is off; a set but malformed one allows nobody.
 */
export function inviteDomainAllows(email: string, domain: string | null | undefined, role: "owner" | "admin" | "member" | "guest"): boolean {
  if (role === "guest" || domain === null || domain === undefined || domain === "") return true;
  const want = cleanDomain(domain);
  return want !== null && emailDomain(email) === want;
}

/** The wizard's first-admin claim: a domain is required, and Google must have verified the address. */
export function firstAdminAllowed(email: string, emailVerified: unknown, draftDomain: unknown): boolean {
  const want = cleanDomain(draftDomain);
  return emailVerified === true && want !== null && emailDomain(email) === want;
}

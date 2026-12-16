/* Helpers shared by the /api/connections routes and the Keys screen: return paths and the redirect address to register with Google. */
export const safeReturn = (r: string | null | undefined) => (r && /^\/(?!\/)[^\s\\]*$/.test(r) ? r : "/meetings");
export const googleRedirectUri = (origin: string) => `${(process.env.APP_URL ?? origin).replace(/\/+$/, "")}/api/connections/google/callback`;
export const microsoftRedirectUri = (origin: string) => `${(process.env.APP_URL ?? origin).replace(/\/+$/, "")}/api/connections/microsoft/callback`;

/** The email in an id_token received straight from Microsoft's token endpoint over TLS (no signature check needed there); the audience must be our client. */
export function idTokenEmail(idToken: string | undefined, clientId: string): string | null {
  try {
    const c = JSON.parse(Buffer.from(idToken?.split(".")[1] ?? "", "base64url").toString()) as { aud?: string; email?: string; preferred_username?: string };
    const e = c.email ?? c.preferred_username;
    return c.aud === clientId && e && /^[^\s@]+@[^\s@]+$/.test(e) ? e.toLowerCase() : null;
  } catch {
    return null;
  }
}
export const webexRedirectUri = (origin: string) => `${(process.env.APP_URL ?? origin).replace(/\/+$/, "")}/api/connections/webex/callback`;

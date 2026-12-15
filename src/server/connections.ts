/* Helpers shared by the /api/connections routes and the Keys screen: return paths and the redirect address to register with Google. */
export const safeReturn = (r: string | null | undefined) => (r && /^\/(?!\/)[^\s\\]*$/.test(r) ? r : "/meetings");
export const googleRedirectUri = (origin: string) => `${(process.env.APP_URL ?? origin).replace(/\/+$/, "")}/api/connections/google/callback`;

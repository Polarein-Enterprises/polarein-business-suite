import "server-only";
/* Identifies this server run (a new build or a restart is a new id); on globalThis so dev hot reloads keep it. See src/lib/version-skew.ts. */
const g = globalThis as unknown as { pbsBuildId?: string };
export const buildId = () => (g.pbsBuildId ??= process.env.NEXT_DEPLOYMENT_ID || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

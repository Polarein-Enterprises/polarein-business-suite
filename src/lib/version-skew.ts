/*
 * An open tab keeps the JavaScript it loaded. After a new build the server no longer knows that tab's server
 * actions ("Failed to find Server Action"), and its pages may be out of date. The tab compares the build id it loaded
 * with the server's (GET /api/version) and, when they differ, reloads fully on the next navigation.
 */
export const isNewBuild = (loaded: string, server: string | null | undefined) => Boolean(server) && server !== loaded;

/** The error Next throws when a server action from an old build is called. */
export const isStaleAction = (reason: unknown) => /Failed to find Server Action|older or newer deployment/i.test(String((reason as { message?: unknown })?.message ?? reason));

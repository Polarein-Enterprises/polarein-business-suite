import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // At server start, not build: a production server with dev autologin or weak secrets refuses to run.
    (await import("./lib/startup-check")).assertProductionConfig();
    // 7.8 GP-1, off unless PBS_RLS=1: refuse a database without the policies, then give every request its own organisation holder.
    const { holdRequests, rlsOn } = await import("./server/db/tenant");
    if (rlsOn()) {
      const { db } = await import("./server/db");
      await (await import("./server/db/rls-check")).assertRowSecurity(db.$client);
      await holdRequests();
    }
    await import("../sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") await import("../sentry.edge.config");
}

// Server Components, route handlers, server actions and proxies.
export const onRequestError = Sentry.captureRequestError;

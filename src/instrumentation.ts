import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // At server start, not build: a production server with dev autologin or weak secrets refuses to run.
    (await import("./lib/startup-check")).assertProductionConfig();
    await import("../sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") await import("../sentry.edge.config");
}

// Server Components, route handlers, server actions and proxies.
export const onRequestError = Sentry.captureRequestError;

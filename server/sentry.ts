/*
 * Sentry for the collab process (Hocuspocus, reminders, recurrence, the meetings worker and the realtime audio gateway
 * that runs inside it). Import this first in server/collab.ts. Same project as the web app, told apart by the
 * `service` tag ("collab"; realtime errors are captured with "realtime"). No DSN: nothing starts. console.error calls
 * (the servers' way of reporting a caught error) become Sentry events too.
 * The BlockNote worker thread runs inside the Next server, so its errors surface through Next's own reporting.
 */
import { execSync } from "node:child_process";
import * as Sentry from "@sentry/node";
import { sentryOptions } from "../src/lib/sentry-options";

let release = process.env.SENTRY_RELEASE;
if (!release) {
  try {
    release = execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    // not a git checkout: events simply carry no release
  }
}

const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) Sentry.init({ ...sentryOptions("collab", dsn, release), integrations: [Sentry.captureConsoleIntegration({ levels: ["error"] })] });

export { Sentry };

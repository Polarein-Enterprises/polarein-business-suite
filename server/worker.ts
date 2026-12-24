/*
 * One more meetings worker, for a server that has many meetings at once: transcribes, separates voices and writes notes,
 * and nothing else. Start as many as needed, on this machine or others, with the same .env, database and data folder:
 *   MEETINGS_MANY_WORKERS=1 pnpm exec tsx --env-file=.env server/worker.ts
 * and set MEETINGS_MANY_WORKERS=1 for the collab server too. docs/meetings/SCALING.md.
 */
import "./sentry";
import { assertProductionConfig } from "../src/lib/startup-check";
import { startMeetingsWorker } from "./meetings-worker";

assertProductionConfig();
startMeetingsWorker(2000, undefined, true);
console.log("[meetings] worker started");

/*
 * 7.8 GP-3: the server's setup checks, for the wizard and (phase 9) About and health. They change nothing and send no mail. A result
 * holds only the fixed text written here: never a value, a host name or an error message. Each has 8 seconds.
 * No gate: callers are setup-actions.ts and, later, an owner/admin-only report.
 */
import "server-only";
import { constants } from "node:fs";
import { access, mkdir, statfs } from "node:fs/promises";
import { and, desc, eq, sql } from "drizzle-orm";
import WebSocket from "ws";
import { SETUP_CHECK_IDS, type SetupCheckId, type SetupCheckResult } from "@/lib/setup/checks-types";
import { db, schema } from "../db";
import { emailConfig, emailReady } from "../mailer";
import { uploadDir } from "../upload-paths";

export const CHECK_TIMEOUT_MS = 8000;
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const WORKER_STALE_MS = 3 * 60_000;
const BACKUP_STALE_MS = 2 * 86_400_000;

const TITLES: Record<SetupCheckId, string> = {
  google: "Google sign-in",
  public_address: "Public address",
  realtime: "Live meeting connection",
  smtp: "Email",
  push: "Browser notifications",
  storage: "File storage",
  database: "Database",
  worker: "Background worker",
  backup: "Database backup",
};

export type CheckDeps = {
  /** The new workspace, once there is one; email is set up per workspace. */
  workspaceId?: string | null;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Resolves when a websocket opens at this address. */
  connect?: (url: string, signal: AbortSignal) => Promise<void>;
  freeBytes?: (dir: string) => Promise<number>;
  timeoutMs?: number;
};

type Outcome = { status: SetupCheckResult["status"]; fix?: string };
const passed: Outcome = { status: "passed" };
const failed = (fix: string): Outcome => ({ status: "failed", fix });
const skipped = (fix: string): Outcome => ({ status: "skipped", fix });

const openSocket = (url: string, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on("open", () => (ws.terminate(), resolve()));
    ws.on("error", reject);
    signal.addEventListener("abort", () => (ws.terminate(), reject(new Error("timeout"))));
  });

async function smtp(workspaceId: string | null | undefined): Promise<Outcome> {
  if (!workspaceId) return skipped("Set up email after the first admin has signed in.");
  const cfg = await emailConfig(workspaceId);
  if (cfg.mode === "off") return skipped("Set up a mail server in Settings, under Organisation, Email.");
  if (cfg.mode === "log") return skipped("Email is only written to the log. Choose a mail server to send it.");
  if (!emailReady(cfg)) return failed("Enter the mail server and the From address.");
  const { outbox, auditLog } = schema;
  const [test] = await db.select({ status: outbox.status, at: outbox.createdAt }).from(outbox).where(and(eq(outbox.workspaceId, workspaceId), eq(outbox.itemRef, "test"))).orderBy(desc(outbox.createdAt)).limit(1);
  const [changed] = await db.select({ at: auditLog.createdAt }).from(auditLog).where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "email.settings"))).orderBy(desc(auditLog.createdAt)).limit(1);
  if (!test || (changed && changed.at > test.at)) return failed("Send a test email to prove the mail server works.");
  return test.status === "sent" ? passed : failed("The last test email failed. Check the server, port and password (some need an app password).");
}

const CHECKS: Record<SetupCheckId, (d: Required<Omit<CheckDeps, "workspaceId">> & CheckDeps, signal: AbortSignal) => Promise<Outcome>> = {
  google: async ({ env }) => {
    const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "APP_URL"].find((k) => !env[k]);
    if (missing) return failed(`${missing} is missing in the .env file.`);
    if ((env.APP_SECRET ?? "").length < 32) return failed("APP_SECRET must be at least 32 characters. Generate one with: openssl rand -hex 32");
    return passed; // the values exist; the first sign-in is the real test
  },
  public_address: async ({ env, fetch: get }, signal) => {
    // Only APP_URL from the environment is ever fetched, never a typed value; redirects are not followed.
    if (!env.APP_URL) return failed("APP_URL is missing in the .env file.");
    if (!env.APP_URL.startsWith("https://")) return failed("Use https. Google sign-in and push need it.");
    const r = await get(`${env.APP_URL.replace(/\/+$/, "")}/api/health`, { redirect: "manual", signal, cache: "no-store" }).catch(() => null);
    const ok = r?.ok && ((await r.json().catch(() => null)) as { ok?: unknown } | null)?.ok === true;
    return ok ? passed : failed("The server cannot reach itself at APP_URL. Check the DNS record, the certificate and that port 443 is open.");
  },
  realtime: async ({ env, connect }, signal) => {
    const url = env.NEXT_PUBLIC_REALTIME_URL;
    if (!url) return skipped("NEXT_PUBLIC_REALTIME_URL is not set, so this cannot be tested from the server.");
    return connect(url, signal).then(() => passed, () => failed("Live meeting connection is not reachable. The proxy must send /rt/ to the realtime service."));
  },
  smtp: ({ workspaceId }) => smtp(workspaceId),
  push: async ({ env }) =>
    ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"].every((k) => env[k]?.trim()) ? passed : skipped("Add VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT to .env (scripts/make-vapid.ts)."),
  storage: async ({ freeBytes }) => {
    const dir = uploadDir();
    try {
      await mkdir(dir, { recursive: true });
      await access(dir, constants.W_OK);
    } catch {
      return failed("The upload folder cannot be written. Check its owner and permissions.");
    }
    return (await freeBytes(dir)) >= MIN_FREE_BYTES ? passed : failed("Less than 2 GB of disk space is free.");
  },
  database: async () => (await db.execute(sql`select 1`), passed),
  worker: async () => {
    const [b] = await db.select({ at: schema.serviceHeartbeats.at }).from(schema.serviceHeartbeats).where(eq(schema.serviceHeartbeats.name, "worker"));
    return b && Date.now() - b.at.getTime() < WORKER_STALE_MS ? passed : failed("The background worker is not running. Restart the collab service.");
  },
  // deploy/polarein notes the time of each good dump here; the app never sees the backup folder.
  backup: async () => {
    const [b] = await db.select({ at: schema.serviceHeartbeats.at }).from(schema.serviceHeartbeats).where(eq(schema.serviceHeartbeats.name, "backup"));
    if (!b) return failed("No database backup yet. On the server run: sudo deploy/polarein timers");
    const age = Date.now() - b.at.getTime();
    const hours = Math.floor(age / 3_600_000);
    const text = `Newest database dump: ${hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`} old.`;
    return age < BACKUP_STALE_MS ? { status: "passed", fix: text } : failed(`${text} On the server run: sudo deploy/polarein timers`);
  },
};

export async function runCheck(id: SetupCheckId, deps: CheckDeps = {}): Promise<SetupCheckResult> {
  const d = { env: process.env, fetch: globalThis.fetch, connect: openSocket, freeBytes: async (dir: string) => statfs(dir).then((s) => s.bavail * s.bsize), timeoutMs: CHECK_TIMEOUT_MS, ...deps };
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Outcome>((resolve) => (timer = setTimeout(() => (stop.abort(), resolve(failed("The check took too long."))), d.timeoutMs)));
  const outcome = await Promise.race([CHECKS[id](d, stop.signal).catch(() => failed("The check itself failed.")), late]);
  clearTimeout(timer);
  return { id, title: TITLES[id], ...outcome };
}

// The backup timer exists only on a dedicated server (deploy/polarein).
export const runChecks = (deps: CheckDeps = {}) =>
  Promise.all(SETUP_CHECK_IDS.filter((id) => id !== "backup" || (deps.env ?? process.env).DEPLOYMENT === "dedicated").map((id) => runCheck(id, deps)));

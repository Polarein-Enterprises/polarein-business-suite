/*
 * 7.3 MT-23: switches the self-hosted Vexa Docker stack on before a bot is needed and off when it is idle (about 2 GB
 * of RAM). This file has no database: the pure decision (decideVexa), the health probe and the docker commands, all
 * injectable for tests. The tick that feeds it is vexa-manager.ts. Env (all optional, docs/meetings/ADMIN.md):
 * VEXA_AUTO=1 turns it on, VEXA_DIR (the Vexa checkout; required: without it auto-start stays off), VEXA_PROJECT (compose project, default
 * vexa-v012, as in Vexa's Makefile), VEXA_START_BEFORE_MIN (10), VEXA_STOP_IDLE_MIN (15).
 * Only Vexa's own compose project is touched: `up -d --no-build` and `stop` (containers and data stay, nothing is pulled
 * or rebuilt). Never prunes, never quits Docker.
 */
import { execFile } from "node:child_process";
import { ownBot } from "../../lib/meetings/notetaker";

export type VexaCfg = { auto: boolean; dir: string; project: string; startBeforeMs: number; stopIdleMs: number };
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
let warnedNoDir = false;
export const vexaCfg = (env: Record<string, string | undefined> = process.env): VexaCfg => {
  const dir = env.VEXA_DIR?.trim() ?? "";
  if (env.VEXA_AUTO === "1" && !dir && !warnedNoDir) {
    warnedNoDir = true;
    console.error("[vexa] VEXA_AUTO=1 needs VEXA_DIR (the path of your Vexa checkout); auto start/stop stays off.");
  }
  return {
    auto: !ownBot(env) && env.VEXA_AUTO === "1" && Boolean(env.VEXA_API_URL?.trim()) && Boolean(dir),
    dir,
    project: env.VEXA_PROJECT?.trim() || "vexa-v012",
    startBeforeMs: num(env.VEXA_START_BEFORE_MIN, 10) * 60_000,
    stopIdleMs: num(env.VEXA_STOP_IDLE_MIN, 15) * 60_000,
  };
};

/* Decision ----------------------------------------------------------------------------------------------------- */

export type VexaInput = {
  now: number;
  cfg: Pick<VexaCfg, "auto" | "startBeforeMs" | "stopIdleMs">;
  /** The gateway answered (any non-5xx). */
  up: boolean;
  /** Running bots Vexa reports; null when it could not say (unreachable, or no permission to ask). */
  bots: number | null;
  /** A PBS meeting has a bot requested, in the lobby or in the call. */
  pbsActive: boolean;
  /** A meeting that needs the bot starts within START_BEFORE (or is running now). */
  needSoon: boolean;
  /** Same, within STOP_IDLE. */
  needWithinIdle: boolean;
  idleSince: number | null;
  /** A start is already in flight. */
  starting: boolean;
  /** When the last start failed (no new try for COOLDOWN_MS). */
  lastFailAt: number | null;
};
export type VexaDecision = { action: "start" | "stop" | "hold"; reason: string; idleSince: number | null };
export const COOLDOWN_MS = 5 * 60_000;

export function decideVexa(i: VexaInput): VexaDecision {
  const hold = (reason: string, idleSince: number | null = null): VexaDecision => ({ action: "hold", reason, idleSince });
  if (!i.cfg.auto) return hold("manager off");
  if (i.starting) return hold("start in progress");
  if (!i.up) {
    if (!i.needSoon) return hold("stopped, nothing needed");
    if (i.lastFailAt !== null && i.now - i.lastFailAt < COOLDOWN_MS) return hold("last start failed, waiting before another try");
    return { action: "start", reason: "a meeting needing the notetaker is due", idleSince: null };
  }
  // Running. Anything uncertain or busy keeps it on.
  if (i.bots === null) return hold("running, bots unknown");
  if (i.bots > 0) return hold("a bot is running");
  if (i.pbsActive) return hold("a PBS meeting has a bot");
  if (i.needWithinIdle || i.needSoon) return hold("a meeting is due soon");
  const since = i.idleSince ?? i.now;
  if (i.now - since >= i.cfg.stopIdleMs) return { action: "stop", reason: `idle for ${Math.round((i.now - since) / 60_000)} min`, idleSince: since };
  return hold("idle, waiting", since);
}

/* Health ------------------------------------------------------------------------------------------------------- */

export type Probe = { up: boolean; bots: number | null };
export async function probeVexa(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): Promise<Probe> {
  const base = env.VEXA_API_URL?.replace(/\/+$/, "");
  if (!base) return { up: false, bots: null };
  try {
    const r = await f(`${base}/bots/status`, { headers: { "X-API-Key": env.VEXA_API_KEY ?? "" }, signal: AbortSignal.timeout(3000) });
    if (r.status >= 500) return { up: false, bots: null };
    if (!r.ok) return { up: true, bots: null };
    const b = (await r.json().catch(() => null)) as { running_bots?: unknown; running?: unknown } | null;
    const list = b?.running_bots ?? b?.running;
    return { up: true, bots: Array.isArray(list) ? list.length : null };
  } catch {
    return { up: false, bots: null };
  }
}

/* Docker ------------------------------------------------------------------------------------------------------- */

export type Runner = (cmd: string, args: string[], opts: { cwd?: string; timeoutMs: number }) => Promise<{ code: number; out: string }>;
export const shellRunner: Runner = (cmd, args, { cwd, timeoutMs }) =>
  new Promise((resolve) => {
    const env = { ...process.env, PATH: `${process.env.PATH ?? ""}:/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin` };
    execFile(cmd, args, { cwd, env, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}`.slice(-500) }));
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const composeArgs = (c: Pick<VexaCfg, "project">, ...rest: string[]) => ["compose", "-p", c.project, "-f", "docker-compose.yml", ...rest];

/** Starts Docker (colima if installed, else Docker Desktop) if needed, brings Vexa's existing containers up, waits for the gateway. Throws with the reason. */
export async function startVexa(cfg: VexaCfg, d: { run?: Runner; probe?: () => Promise<Probe>; wait?: (ms: number) => Promise<unknown>; dockerWaitMs?: number; healthWaitMs?: number } = {}) {
  const run = d.run ?? shellRunner, probe = d.probe ?? probeVexa, wait = d.wait ?? sleep;
  const dockerWait = d.dockerWaitMs ?? 180_000, healthWait = d.healthWaitMs ?? 180_000;
  if ((await run("docker", ["info"], { timeoutMs: 20_000 })).code !== 0) {
    if ((await run("colima", ["start"], { timeoutMs: 180_000 })).code !== 0) await run("open", ["-a", "Docker"], { timeoutMs: 20_000 });
    let ok = false;
    for (let t = 0; t < dockerWait && !ok; t += 5000) ((await wait(5000)), (ok = (await run("docker", ["info"], { timeoutMs: 20_000 })).code === 0));
    if (!ok) throw new Error("Docker did not start in time.");
  }
  const up = await run("docker", composeArgs(cfg, "up", "-d", "--no-build"), { cwd: `${cfg.dir}/deploy/compose`, timeoutMs: 180_000 });
  if (up.code !== 0) throw new Error(`docker compose up failed: ${up.out.trim().slice(-200)}`);
  for (let t = 0; t < healthWait; t += 5000) {
    if ((await probe()).up) return;
    await wait(5000);
  }
  throw new Error("Vexa did not answer in time.");
}

/** Stops (does not remove) Vexa's containers. */
export async function stopVexa(cfg: VexaCfg, run: Runner = shellRunner) {
  const r = await run("docker", composeArgs(cfg, "stop"), { cwd: `${cfg.dir}/deploy/compose`, timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`docker compose stop failed: ${r.out.trim().slice(-200)}`);
}

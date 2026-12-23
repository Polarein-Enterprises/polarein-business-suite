/*
 * 7.3 MT-23: the Vexa on/off manager, run from notetakerTick (the worker's 15 s tick, in the collab process): it looks
 * at the meetings and at Vexa, asks decideVexa what to do and does it in the background (one start or stop in flight,
 * never blocks the tick). Every start and stop is logged and written to audit_log. See vexa-stack.ts for the config.
 */
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { endOf, MAX_AUTO_TRIES, noBotReason, readNt } from "../../lib/meetings/notetaker";
import { db, schema } from "../db";
import { orgStaying, workspaceMeta } from "./core";
import { decideVexa, probeVexa, startVexa, stopVexa, vexaCfg, type Probe, type VexaCfg } from "./vexa-stack";

const { meetings, pages, auditLog, workspaces } = schema;

const mem = { inFlight: false, idleSince: null as number | null, lastFailAt: null as number | null, up: null as boolean | null };

/** While the manager is on and Vexa is not known to be up, the scheduler holds its joins (a refused join is not retried). */
export const vexaBlocking = (env: Record<string, string | undefined> = process.env) => vexaCfg(env).auto && mem.up !== true;

/** Planned online meetings that want the bot, not over, starting within windowMs of now (no limit: windowMs undefined). Earliest first. */
export async function neededMeetings(now: Date, windowMs?: number, limit = 50, workspaceId?: string) {
  const rows = await db
    .select({ m: meetings })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.status, "scheduled"), eq(meetings.mode, "online"), sql`${meetings.joinUrl} is not null`, windowMs === undefined ? undefined : lte(meetings.heldAt, new Date(now.getTime() + windowMs)), sql`coalesce(${meetings.scheduledEnd}, ${meetings.heldAt} + interval '1 hour') > ${now.toISOString()}::timestamptz`, isNull(pages.deletedAt), orgStaying, workspaceId ? eq(meetings.workspaceId, workspaceId) : undefined))
    .orderBy(meetings.heldAt)
    .limit(limit);
  const cache = new Map<string, Awaited<ReturnType<typeof workspaceMeta>>["settings"]>();
  const out: (typeof meetings.$inferSelect)[] = [];
  for (const { m } of rows) {
    if (!cache.has(m.workspaceId)) cache.set(m.workspaceId, (await workspaceMeta(m.workspaceId)).settings);
    const nt = readNt(m.options);
    if (nt && (["removed", "skipped", "left"].includes(nt.state) || (nt.state === "failed" && nt.attempts >= MAX_AUTO_TRIES))) continue; // no bot will be sent
    if (!noBotReason(m, cache.get(m.workspaceId)!) && endOf(m).getTime() > now.getTime()) out.push(m);
  }
  return out;
}

async function audit(action: string, workspaceId: string | undefined, detail: Record<string, unknown>) {
  console.log(`[vexa] ${action}`, JSON.stringify(detail));
  const ws = workspaceId ?? (await db.select({ id: workspaces.id }).from(workspaces).limit(1))[0]?.id;
  if (ws) await db.insert(auditLog).values({ workspaceId: ws, actorId: null, action, detail }).catch(() => undefined);
}

export type VexaDeps = { cfg?: VexaCfg; probe?: () => Promise<Probe>; start?: (c: VexaCfg) => Promise<void>; stop?: (c: VexaCfg) => Promise<void> };

/** One pass. Returns the decision (for tests); a start or stop runs in the background and is awaited only via `settle`. */
export async function vexaTick(now = new Date(), d: VexaDeps = {}, workspaceId?: string) {
  const cfg = d.cfg ?? vexaCfg();
  if (!cfg.auto) return null;
  const t = now.getTime();
  const probe = await (d.probe ?? probeVexa)();
  mem.up = probe.up;
  const soon = await neededMeetings(now, Math.max(cfg.startBeforeMs, cfg.stopIdleMs), 50, workspaceId);
  const needSoon = soon.some((m) => m.heldAt.getTime() <= t + cfg.startBeforeMs);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(meetings).where(and(sql`${meetings.options} #>> '{nt,state}' in ('requested', 'lobby', 'in_call')`, workspaceId ? eq(meetings.workspaceId, workspaceId) : undefined));
  const decision = decideVexa({ now: t, cfg, up: probe.up, bots: probe.bots, pbsActive: n > 0, needSoon, needWithinIdle: soon.length > 0, idleSince: mem.idleSince, starting: mem.inFlight, lastFailAt: mem.lastFailAt });
  mem.idleSince = decision.idleSince;
  if (decision.action === "hold") return decision;
  mem.inFlight = true;
  const ws = soon[0]?.workspaceId;
  const job = (async () => {
    try {
      if (decision.action === "start") {
        await audit("vexa.start", ws, { reason: decision.reason });
        await (d.start ?? ((c) => startVexa(c)))(cfg);
        mem.up = true;
        mem.lastFailAt = null;
        await audit("vexa.started", ws, {});
      } else {
        await audit("vexa.stop", ws, { reason: decision.reason });
        await (d.stop ?? ((c) => stopVexa(c)))(cfg);
        mem.up = false;
        mem.idleSince = null;
      }
    } catch (e) {
      mem.lastFailAt = Date.now();
      await audit(`vexa.${decision.action}_failed`, ws, { error: e instanceof Error ? e.message : String(e) });
    } finally {
      mem.inFlight = false;
    }
  })();
  return { ...decision, settle: job };
}

/** For Settings: one line of state. Computed live in the web process (health probe, the meetings and the last audit line). */
export async function vexaStatus(workspaceId: string, now = new Date()) {
  const cfg = vexaCfg();
  const probe = await probeVexa();
  const next = (await neededMeetings(now, undefined, 1))[0];
  const [last] = await db.select({ action: auditLog.action, at: auditLog.createdAt }).from(auditLog).where(and(eq(auditLog.workspaceId, workspaceId), inArray(auditLog.action, ["vexa.start", "vexa.started", "vexa.stop"]))).orderBy(desc(auditLog.createdAt)).limit(1);
  const starting = !probe.up && last?.action === "vexa.start" && now.getTime() - last.at.getTime() < 6 * 60_000;
  const state = !process.env.VEXA_API_URL?.trim() ? "off" : probe.up ? "running" : starting ? "starting" : "stopped";
  return { auto: cfg.auto, state: state as "off" | "running" | "starting" | "stopped", next: next?.heldAt.toISOString() ?? null };
}


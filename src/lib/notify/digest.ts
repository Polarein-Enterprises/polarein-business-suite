/*
 * The daily digest (7.7 SN-13): who is due, which window it covers, the lines, and the signed one-click unsubscribe token.
 * Lines hold page titles, names and counts, never page text. Pure: the clock is a parameter.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { translator } from "../../i18n/translator";
import { clean } from "./sentences";

export const DIGEST_MAX_LINES = 40;
export const DEFAULT_DIGEST_HOUR = 9;
const DAY_MS = 86_400_000;

export type DigestEntry = {
  teamspace: string;
  title: string;
  /** Names of the other people who edited the page in the window. */
  editors: string[];
  rowsUpdated: number;
  newComments: number;
};
export type DigestGroup = { teamspace: string; lines: string[] };
export type Digest = { groups: DigestGroup[]; shown: number; more: number };

export function digestLine(e: DigestEntry, t = translator("en", "mail.digest")): string | null {
  const names = [...new Set(e.editors.map((n) => clean(n, 60)).filter(Boolean))];
  const parts: string[] = [];
  if (names.length === 1) parts.push(t("editedBy", { name: names[0] }));
  else if (names.length === 2) parts.push(t("editedByTwo", { first: names[0], second: names[1] }));
  else if (names.length > 2) parts.push(t("editedByMany", { name: names[0], count: names.length - 1 }));
  if (e.rowsUpdated > 0) parts.push(t("rows", { count: e.rowsUpdated }));
  if (e.newComments > 0) parts.push(t("comments", { count: e.newComments }));
  return parts.length ? t("line", { title: clean(e.title, 120) || t("untitled"), parts: parts.join(", ") }) : null;
}

/**
 * Lines grouped by teamspace (in order of first appearance), at most 40 in all, then "and N more". Returns null when there is
 * nothing to say: an empty digest is never sent. The caller still advances `last_digest_at`.
 */
export function buildDigestLines(entries: DigestEntry[], max = DIGEST_MAX_LINES, t = translator("en", "mail.digest")): Digest | null {
  const lined = entries.map((e) => ({ teamspace: clean(e.teamspace, 80) || t("other"), line: digestLine(e, t) })).filter((x): x is { teamspace: string; line: string } => x.line !== null);
  if (!lined.length) return null;
  const groups = new Map<string, string[]>();
  for (const { teamspace, line } of lined.slice(0, max)) (groups.get(teamspace) ?? groups.set(teamspace, []).get(teamspace)!).push(line);
  return { groups: [...groups].map(([teamspace, lines]) => ({ teamspace, lines })), shown: Math.min(lined.length, max), more: Math.max(0, lined.length - max) };
}

/** The window a digest covers: since the last one, or 24 hours the first time. */
export function digestWindow(lastDigestAt: Date | null, now: Date): { since: Date; until: Date } {
  return { since: lastDigestAt ?? new Date(now.getTime() - DAY_MS), until: now };
}

function localParts(now: Date, timeZone: string): { hour: number; weekday: number; day: string } {
  let tz = timeZone;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = "UTC"; }
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour) % 24, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), day: `${p.year}-${p.month}-${p.day}` };
}

export type DigestDueInput = {
  now: Date;
  enabled: boolean;
  /** 0 to 23, in the person's time zone. */
  hour: number;
  weekdaysOnly: boolean;
  timeZone: string;
  lastDigestAt: Date | null;
  /** The organisation's master email switch (false while mail is not set up). */
  emailEnabled: boolean;
};

/** Hourly run: is this person's digest due now. Once per local day, at the chosen hour, weekends skipped when asked. */
export function isDigestDue(i: DigestDueInput): boolean {
  if (!i.enabled || !i.emailEnabled || !Number.isInteger(i.hour) || i.hour < 0 || i.hour > 23) return false;
  const now = localParts(i.now, i.timeZone);
  if (now.hour !== i.hour) return false;
  if (i.weekdaysOnly && (now.weekday === 0 || now.weekday === 6)) return false;
  return !i.lastDigestAt || localParts(i.lastDigestAt, i.timeZone).day !== now.day;
}

/* ---- signed one-click unsubscribe ---- */

const b64 = (b: Buffer) => b.toString("base64url");

/** `<userId>.<epoch>.<hmac>`: bumping the person's `digest_unsub_epoch` revokes old links. */
export function signDigestToken(userId: string, epoch: number, secret: string): string {
  if (!secret) throw new Error("signDigestToken: a secret is required");
  const body = `${userId}.${epoch}`;
  return `${body}.${b64(createHmac("sha256", secret).update(`digest-unsub:${body}`).digest())}`;
}

/** The user id and epoch if the signature is good, else null. The server then checks the epoch against the stored one. */
export function verifyDigestToken(token: string, secret: string): { userId: string; epoch: number } | null {
  if (!secret || typeof token !== "string" || token.length > 200) return null;
  const m = /^([0-9a-f-]{36})\.(\d{1,9})\.([A-Za-z0-9_-]{43})$/i.exec(token);
  if (!m) return null;
  const want = Buffer.from(signDigestToken(m[1], Number(m[2]), secret).split(".")[2]);
  const got = Buffer.from(m[3]);
  return want.length === got.length && timingSafeEqual(want, got) ? { userId: m[1], epoch: Number(m[2]) } : null;
}

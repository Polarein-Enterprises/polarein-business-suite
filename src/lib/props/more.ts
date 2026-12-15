/*
 * The "more" column types (Tracking, Workflow, Rich): their stored shapes, cleaning, text and comparison, as pure
 * functions the registry, the views, the cells and the tests share. Nothing here imports the registry.
 *
 * Stored cell values (pages.props[propId]):
 *   rating        integer 1..max (0 is stored as nothing)
 *   progress      number 0..100; with a source column it is read from that column's value instead
 *   currency      number (the column's currency) or { a: amount, c: "USD" } when the column takes a code per cell
 *   time          "HH:mm" (24 hour, wall clock)
 *   place         { address, lat?, lng? }
 *   verification  { by, at, owner? } (absent: unverified); expiry is worked out on read
 *   approval      { state: "approved"|"rejected"|"changes", by, at, comment? } (absent: pending)
 *   sla           nothing: elapsed time is worked out on read from a date column or the row's creation
 *   status_history nothing: the server fills row.computed[propId] from status_transitions
 *   color         "#rrggbb"
 *   icon          an emoji or a short symbol
 *   barcode       the text the code stands for
 *   signature     { url, name, by, at } (the PNG is stored like a file)
 *   vote          user id[]
 * User-bound types (verification, approval, signature, vote) are stamped and checked on the server (server/more-types.ts).
 */
import { formatNumber } from "../number-format";
import type { NumberFormat, PropConfig, PropOption, PropType } from "./types";

export const MORE_TYPES = ["rating", "progress", "currency", "time", "place", "verification", "approval", "sla", "status_history", "color", "icon", "barcode", "signature", "vote"] as const satisfies readonly PropType[];
export type MoreType = (typeof MORE_TYPES)[number];
const MORE = new Set<string>(MORE_TYPES);
export const isMore = (t: string): t is MoreType => MORE.has(t);
/** Types whose value is stamped with, or limited by, the person who writes it. */
export const ACTOR_TYPES = new Set<string>(["verification", "approval", "signature", "vote"]);
/** Types the Add a property popup groups, in menu order. */
export const MORE_GROUPS = {
  Tracking: ["progress", "rating", "sla", "status_history", "vote"],
  Workflow: ["approval", "verification"],
  Rich: ["currency", "place", "color", "icon", "barcode", "signature", "time"],
} as const satisfies Record<string, readonly MoreType[]>;

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const obj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
const NOW = () => new Date();

/**
 * A user-bound value (verification, approval, signature, vote) is stamped with the person writing it. Only the server
 * does that (server/more-types.ts bindActor, then `trust`), so `clean` refuses such a value from anywhere else: a
 * paste, a button, a template or a form can clear it but not forge it.
 */
const trusted = new WeakSet<object>();
export const trust = <T>(v: T): T => (v && typeof v === "object" ? (trusted.add(v as object), v) : v);
export function actorClean<T>(v: unknown, clean: (v: unknown) => T | null): T | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "object" || !trusted.has(v)) throw new Error("This is set from its own cell, by the person it is about.");
  return clean(v);
}

/* ---------- states shown as options (so filters, sorts and groups treat them like a select) ---------- */

const state = (id: string, name: string, color: PropOption["color"]): PropOption => ({ id, name, color });
export const STATE_OPTIONS: Partial<Record<MoreType, PropOption[]>> = {
  verification: [state("unverified", "Unverified", "gray"), state("verified", "Verified", "green"), state("expired", "Expired", "amber")],
  approval: [state("pending", "Pending", "gray"), state("approved", "Approved", "green"), state("rejected", "Rejected", "red"), state("changes", "Changes requested", "amber")],
  sla: [state("on-track", "On track", "green"), state("at-risk", "At risk", "amber"), state("breached", "Breached", "red")],
};
export const hasStates = (t: string) => t in STATE_OPTIONS;
const stateName = (t: MoreType, id: string) => STATE_OPTIONS[t]?.find((o) => o.id === id)?.name ?? "";

/* ---------- rating ---------- */

export const RATING_ICONS = ["star", "heart", "flag"] as const;
export type RatingConfig = { max: number; icon: (typeof RATING_ICONS)[number] };
export const ratingConfig = (c?: PropConfig): RatingConfig => ({ max: 5, icon: "star", ...c?.rating });
export function cleanRating(max: number, v: unknown): number | null {
  if (v === null || v === undefined || v === "" || v === 0) return null;
  if (!num(v) || !Number.isInteger(v) || v < 0 || v > max) throw new Error(`A rating is a whole number from 1 to ${max}.`);
  return v;
}
export const ratingText = (max: number, v: unknown) => (num(v) ? `${v}/${max}` : "");

/* ---------- progress ---------- */

export type ProgressConfig = { display: "bar" | "ring"; source?: string };
export const progressConfig = (c?: PropConfig): ProgressConfig => ({ display: "bar", ...c?.progress });
const clampPct = (n: number) => Math.round(Math.max(0, Math.min(100, n)) * 100) / 100;
/** The percentage a progress cell shows: typed, or read from its source column (a rollup, formula, number or checkbox). */
export function progressOf(row: { props?: Record<string, unknown> | null; computed?: Record<string, unknown> | null }, propId: string, cfg: ProgressConfig): number | null {
  if (cfg.source) {
    const v = row.computed?.[cfg.source] ?? row.props?.[cfg.source];
    return v === true ? 100 : num(v) ? clampPct(v) : null;
  }
  const v = row.props?.[propId];
  return num(v) ? clampPct(v) : null;
}
export function cleanProgress(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (!num(v) || v < 0 || v > 100) throw new Error("Progress is a number from 0 to 100.");
  return clampPct(v);
}

/* ---------- currency ---------- */

export type CurrencyConfig = { code: string; perCell: boolean; decimals?: number | null; grouping?: NumberFormat["grouping"] };
export const currencyConfig = (c?: PropConfig): CurrencyConfig => ({ code: "INR", perCell: false, ...c?.currency });
/** A stored currency value as amount and code (the column's code when the cell has none). */
export function currencyParts(cfg: CurrencyConfig, v: unknown): { amount: number; code: string } | null {
  if (num(v)) return { amount: v, code: cfg.code };
  if (obj(v) && num(v.a)) return { amount: v.a, code: typeof v.c === "string" && /^[A-Z]{3}$/.test(v.c) ? v.c : cfg.code };
  return null;
}
export function cleanCurrency(cfg: CurrencyConfig, v: unknown): unknown {
  if (v === null || v === undefined || v === "") return null;
  const raw = num(v) ? { amount: v, code: cfg.code } : obj(v) && num(v.a) ? { amount: v.a, code: str(v.c, 3) || cfg.code } : null;
  if (!raw || Math.abs(raw.amount) > 1e15) throw new Error("That isn't a valid amount.");
  if (!/^[A-Z]{3}$/.test(raw.code)) throw new Error("A currency code is three capital letters, like USD.");
  return cfg.perCell ? { a: raw.amount, c: raw.code } : raw.amount;
}
/** The currency's own number of decimals (2 for ₹ and $, 0 for ¥) unless the column fixes it. */
const digits = new Map<string, number>();
const minorUnits = (code: string) => digits.get(code) ?? (digits.set(code, new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2).get(code) as number);
export const formatCurrency = (cfg: CurrencyConfig, amount: number, code = cfg.code) => formatNumber(amount, { kind: "currency", currency: code, decimals: cfg.decimals ?? minorUnits(code), grouping: cfg.grouping ?? "indian" });
export function currencyText(cfg: CurrencyConfig, v: unknown): string {
  const p = currencyParts(cfg, v);
  return p ? formatCurrency(cfg, p.amount, p.code) : "";
}
/** "₹1,200 · $50": a total per currency, in order of first use. */
export function sumByCurrency(cfg: CurrencyConfig, values: unknown[]): string | null {
  const t = new Map<string, number>();
  for (const v of values) {
    const p = currencyParts(cfg, v);
    if (p) t.set(p.code, (t.get(p.code) ?? 0) + p.amount);
  }
  return t.size ? [...t].map(([c, n]) => formatCurrency(cfg, n, c)).join(" · ") : null;
}
/** "1,200.5", "USD 12", "12 EUR" (code optional); null when there is no amount. */
export function parseCurrency(cfg: CurrencyConfig, s: string): { amount: number; code: string } | null {
  const t = s.trim();
  const code = t.match(/\b([A-Za-z]{3})\b/)?.[1]?.toUpperCase();
  const n = Number(t.replace(/[A-Za-z]{3}/g, "").replace(/[^\d.eE+-]/g, ""));
  if (!/\d/.test(t) || !Number.isFinite(n)) return null;
  return { amount: n, code: code ?? cfg.code };
}

/* ---------- time of day ---------- */

/** "9:30 pm", "21:30", "9pm", "0930" → "21:30"; null when it isn't a time. */
export function parseTime(s: string): string | null {
  const m = s.trim().toLowerCase().match(/^(\d{1,2})(?::?([0-5]\d))?\s*(a|p)?\.?m?\.?$/);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === "p" ? 12 : 0);
  }
  return h > 23 ? null : `${String(h).padStart(2, "0")}:${m[2] ?? "00"}`;
}
export const isTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export function formatTime(v: unknown, hour12: boolean): string {
  if (!isTime(v)) return "";
  if (!hour12) return v;
  const h = Number(v.slice(0, 2));
  return `${h % 12 || 12}:${v.slice(3)} ${h < 12 ? "AM" : "PM"}`;
}

/* ---------- place ---------- */

export type PlaceValue = { address: string; lat?: number; lng?: number };
export function cleanPlace(v: unknown): PlaceValue | null {
  if (v === null || v === undefined || v === "") return null;
  const o = typeof v === "string" ? { address: v } : v;
  if (!obj(o)) throw new Error("That isn't a valid place.");
  const address = str(o.address, 500).trim();
  const lat = o.lat === undefined || o.lat === null || o.lat === "" ? undefined : Number(o.lat);
  const lng = o.lng === undefined || o.lng === null || o.lng === "" ? undefined : Number(o.lng);
  if ((lat !== undefined && !(lat >= -90 && lat <= 90)) || (lng !== undefined && !(lng >= -180 && lng <= 180)) || (lat === undefined) !== (lng === undefined)) throw new Error("Latitude is -90 to 90 and longitude -180 to 180; give both or neither.");
  if (!address && lat === undefined) return null;
  return { address, ...(lat !== undefined && lng !== undefined ? { lat, lng } : {}) };
}
export const placeText = (v: unknown) => (obj(v) ? str(v.address) || (num(v.lat) && num(v.lng) ? `${v.lat}, ${v.lng}` : "") : "");
/** Opens in Google Maps: the pin when there are coordinates, else a search for the address. */
export function mapsUrl(v: unknown): string | null {
  if (!obj(v)) return null;
  const q = num(v.lat) && num(v.lng) ? `${v.lat},${v.lng}` : str(v.address).trim();
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}
/** "12 MG Road @12.97,77.59" ↔ a place (CSV). */
export const placeCsv = (v: unknown) => (obj(v) ? `${str(v.address)}${num(v.lat) && num(v.lng) ? ` @${v.lat},${v.lng}` : ""}`.trim() : "");
export function placeFromCsv(s: string): PlaceValue | null {
  const m = s.match(/^(.*?)\s*@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s*$/);
  try {
    return m ? cleanPlace({ address: m[1], lat: Number(m[2]), lng: Number(m[3]) }) : cleanPlace(s.trim());
  } catch {
    return null;
  }
}

/* ---------- verification ---------- */

export type VerificationConfig = { expiryDays: number | null };
export const verificationConfig = (c?: PropConfig): VerificationConfig => ({ expiryDays: null, ...c?.verification });
export type Verification = { by: string; at: string; owner?: string };
export const EXPIRY_CHOICES = [7, 30, 90, 180, 365] as const;
export const verifyExpiry = (cfg: VerificationConfig, at: string): number | null => (cfg.expiryDays ? Date.parse(at) + cfg.expiryDays * 864e5 : null);
export function verifyState(cfg: VerificationConfig, v: unknown, now = NOW()): "unverified" | "verified" | "expired" {
  if (!obj(v) || typeof v.at !== "string" || Number.isNaN(Date.parse(v.at))) return "unverified";
  const end = verifyExpiry(cfg, v.at);
  return end !== null && now.getTime() >= end ? "expired" : "verified";
}
export function cleanVerification(v: unknown): Verification | null {
  if (v === null || v === undefined || v === "") return null;
  if (!obj(v) || typeof v.by !== "string" || typeof v.at !== "string" || Number.isNaN(Date.parse(v.at))) throw new Error("That isn't a valid verification.");
  return { by: v.by.slice(0, 64), at: new Date(v.at).toISOString(), ...(typeof v.owner === "string" && v.owner ? { owner: v.owner.slice(0, 64) } : {}) };
}

/* ---------- approval ---------- */

export type ApprovalConfig = { approvers: string[] };
export const approvalConfig = (c?: PropConfig): ApprovalConfig => ({ approvers: [], ...c?.approval });
export type Approval = { state: "approved" | "rejected" | "changes"; by: string; at: string; comment?: string };
export const APPROVAL_STATES = ["approved", "rejected", "changes"] as const;
export const approvalState = (v: unknown): "pending" | "approved" | "rejected" | "changes" => (obj(v) && (APPROVAL_STATES as readonly unknown[]).includes(v.state) ? (v.state as Approval["state"]) : "pending");
export function cleanApproval(v: unknown): Approval | null {
  if (v === null || v === undefined || v === "") return null;
  if (!obj(v) || !(APPROVAL_STATES as readonly unknown[]).includes(v.state) || typeof v.by !== "string" || typeof v.at !== "string" || Number.isNaN(Date.parse(v.at))) throw new Error("That isn't a valid approval.");
  const comment = str(v.comment, 1000).trim();
  return { state: v.state as Approval["state"], by: v.by.slice(0, 64), at: new Date(v.at).toISOString(), ...(comment ? { comment } : {}) };
}

/* ---------- age / SLA ---------- */

export type SlaConfig = { from: string; targetMinutes: number; riskPct: number };
export const slaConfig = (c?: PropConfig): SlaConfig => ({ from: "created", targetMinutes: 2880, riskPct: 80, ...c?.sla });
const WORKSPACE_TZ = "Asia/Kolkata";
/** A wall-clock "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm" in the workspace time zone as epoch milliseconds. */
export function wallMs(s: string, tz = WORKSPACE_TZ): number {
  const asUtc = Date.parse(s.length === 10 ? `${s}T00:00:00Z` : `${s}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(asUtc)).map((x) => [x.type, x.value]));
  return asUtc - (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - asUtc);
}
/** Minutes since the chosen date column (its start) or the row's creation; null when there is no starting point. */
export function slaElapsed(row: { props?: Record<string, unknown> | null; meta?: { createdAt?: string } | null }, cfg: SlaConfig, now = NOW()): number | null {
  let start: number | null = null;
  if (cfg.from === "created") start = row.meta?.createdAt ? Date.parse(row.meta.createdAt) : null;
  else {
    const d = row.props?.[cfg.from];
    const s = typeof d === "string" ? d.split("/")[0] : "";
    start = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s) ? wallMs(s) : null;
  }
  return start === null || Number.isNaN(start) ? null : Math.max(0, Math.floor((now.getTime() - start) / 60_000));
}
export function slaState(cfg: SlaConfig, elapsed: number | null): "on-track" | "at-risk" | "breached" | null {
  if (elapsed === null || !(cfg.targetMinutes > 0)) return null;
  return elapsed >= cfg.targetMinutes ? "breached" : elapsed >= (cfg.targetMinutes * cfg.riskPct) / 100 ? "at-risk" : "on-track";
}
/** 4300 → "2d 23h", 95 → "1h 35m", 40 → "40m". */
export function spanText(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m}m`;
  if (m < 1440) return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return h ? `${d}d ${h}h` : `${d}d`;
}
export const slaText = (cfg: SlaConfig, elapsed: number | null) => {
  const s = slaState(cfg, elapsed);
  return s && elapsed !== null ? `${spanText(elapsed)} of ${spanText(cfg.targetMinutes)} · ${stateName("sla", s)}` : "";
};
/** The target as hours or days for the config editor. */
export const TARGET_UNITS = { minutes: 1, hours: 60, days: 1440 } as const;

/* ---------- status history ---------- */

export type Transition = { from: string | null; to: string | null; at: number };
/** `names` and `colors` (option id → name, colour) are added by the server so a cell can show the statuses without the column. */
export type HistoryValue = { per: Record<string, number>; total: number; done: boolean; current: string | null; names?: Record<string, string>; colors?: Record<string, string> };
/**
 * Time spent in each status (milliseconds) and the cycle time, from the row's creation and its status changes (oldest
 * first). The cycle ends when the row last entered a Complete status; until then it runs to now.
 */
export function statusHistory(createdAt: number, current: string | null, ts: Transition[], now: number, isDone: (id: string) => boolean): HistoryValue {
  const per: Record<string, number> = {};
  let at = current;
  if (ts.length) at = ts[0].from;
  let t = createdAt;
  let doneAt: number | null = null;
  for (const x of ts) {
    if (at) per[at] = (per[at] ?? 0) + Math.max(0, x.at - t);
    at = x.to;
    t = x.at;
    doneAt = x.to && isDone(x.to) ? x.at : null;
  }
  const done = Boolean(at && isDone(at));
  if (at && !done) per[at] = (per[at] ?? 0) + Math.max(0, now - t);
  const end = done ? (doneAt ?? (ts.length ? t : createdAt)) : now;
  return { per, total: Math.max(0, end - createdAt), done, current };
}
export type StatusHistoryConfig = { statusPropId: string };
export const historyOfRow = (row: { computed?: Record<string, unknown> | null }, propId: string): HistoryValue | null => {
  const v = row.computed?.[propId];
  return obj(v) && num(v.total) && obj(v.per) ? (v as unknown as HistoryValue) : null;
};
export const historyMinutes = (v: HistoryValue | null) => (v ? Math.round(v.total / 60_000) : null);
export function historyText(v: HistoryValue | null): string {
  if (!v) return "";
  const names = (id: string) => v.names?.[id] ?? "";
  const parts = Object.entries(v.per).filter(([, ms]) => ms >= 60_000).map(([id, ms]) => `${names(id) || "Removed"} ${spanText(ms / 60_000)}`);
  return `${spanText(v.total / 60_000)}${v.done ? " cycle" : " so far"}${parts.length ? ` · ${parts.join(", ")}` : ""}`;
}

/* ---------- color, icon, barcode ---------- */

export function cleanHex(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  const m = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (!m) throw new Error("A colour is a hex code like #3b82f6.");
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return `#${h}`;
}
/** Black or white text for a swatch. */
export function inkOn(hex: string): "#000" | "#fff" {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6 ? "#000" : "#fff";
}
export function cleanIcon(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const s = typeof v === "string" ? v.trim() : "";
  const n = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  if (!s || s.length > 16 || n > 3 || /[<>&"'\s]/.test(s)) throw new Error("An icon is one emoji or symbol.");
  return s;
}
export const BARCODE_FORMATS = ["qr", "code39"] as const;
export type BarcodeConfig = { format: (typeof BARCODE_FORMATS)[number] };
export const barcodeConfig = (c?: PropConfig): BarcodeConfig => ({ format: "qr", ...c?.barcode });
export const CODE39_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";
export function cleanBarcode(cfg: BarcodeConfig, v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !v.trim()) throw new Error("That isn't a valid code text.");
  const s = v.trim();
  if (s.length > (cfg.format === "qr" ? 271 : 40)) throw new Error(cfg.format === "qr" ? "A QR code holds up to 271 characters." : "A Code 39 barcode holds up to 40 characters.");
  if (cfg.format === "qr" && new TextEncoder().encode(s).length > 271) throw new Error("That is too long for a QR code (271 bytes at most).");
  if (cfg.format === "code39" && ![...s.toUpperCase()].every((c) => CODE39_CHARS.includes(c))) throw new Error("Code 39 takes letters, digits and - . $ / + % or space.");
  return cfg.format === "code39" ? s.toUpperCase() : s;
}
/** Code 39 as bar and gap widths (1 narrow, 3 wide), starting with a bar; `*` start and stop included. */
const C39: Record<string, string> = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
  A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn", G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn",
  K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww", O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn", S: "nnwnnnwwn", T: "nnnnwnwwn",
  U: "wwnnnnnnw", V: "nwwnnnnnw", W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn", "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn",
  $: "nwnwnwnnn", "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn",
};
/** [x, width] of each bar in narrow-module units, and the total width. */
export function code39Bars(text: string): { bars: [number, number][]; width: number } {
  const bars: [number, number][] = [];
  let x = 0;
  for (const ch of `*${text.toUpperCase()}*`) {
    const p = C39[ch];
    if (!p) continue;
    for (let i = 0; i < 9; i++) {
      const w = p[i] === "w" ? 3 : 1;
      if (i % 2 === 0) bars.push([x, w]);
      x += w;
    }
    x += 1; // the narrow gap between characters
  }
  return { bars, width: x - 1 };
}

/* ---------- signature, vote ---------- */

export type Signature = { url: string; name: string; by: string; at: string };
export function cleanSignature(v: unknown): Signature | null {
  if (v === null || v === undefined || v === "") return null;
  if (!obj(v) || typeof v.url !== "string" || !/^\/api\/files\/[0-9a-f-]{36}$/.test(v.url) || typeof v.by !== "string" || typeof v.at !== "string" || Number.isNaN(Date.parse(v.at))) throw new Error("That isn't a valid signature.");
  return { url: v.url, name: str(v.name, 255) || "signature.png", by: v.by.slice(0, 64), at: new Date(v.at).toISOString() };
}
export function cleanVotes(v: unknown): string[] | null {
  if (v === null || v === undefined || v === "") return null;
  if (!Array.isArray(v) || v.length > 5000 || v.some((x) => typeof x !== "string" || !x || x.length > 64)) throw new Error("That isn't a valid vote list.");
  const out = [...new Set(v as string[])];
  return out.length ? out : null;
}
/** What a vote toggle may change: exactly the voter's own id added or removed. */
export const voteToggled = (before: unknown, after: unknown, me: string): boolean => {
  const a = new Set(Array.isArray(before) ? (before as string[]) : []);
  const b = new Set(Array.isArray(after) ? (after as string[]) : []);
  const changed = [...new Set([...a, ...b])].filter((x) => a.has(x) !== b.has(x));
  return changed.length <= 1 && changed.every((x) => x === me);
};

/* ---------- reading a value for views and formulas ---------- */

type RowLike = { id?: string; title?: string; props?: Record<string, unknown> | null; computed?: Record<string, unknown> | null; meta?: { createdAt?: string } | null };
/**
 * A cell normalised for filters, sorts, groups and calculations: a number (rating, progress, amount, vote count, cycle
 * minutes), an option id for state types (verification, approval, SLA), or text.
 */
export function moreValue(row: RowLike, p: { id: string; type: string; config?: PropConfig | null }, now = NOW()): unknown {
  const v = row.props?.[p.id] ?? null;
  switch (p.type as MoreType) {
    case "rating": return num(v) ? v : null;
    case "progress": return progressOf(row, p.id, progressConfig(p.config ?? undefined));
    case "currency": return currencyParts(currencyConfig(p.config ?? undefined), v)?.amount ?? null;
    case "time": return isTime(v) ? v : null;
    case "place": return placeText(v) || null;
    case "verification": return verifyState(verificationConfig(p.config ?? undefined), v, now);
    case "approval": return approvalState(v);
    case "sla": {
      const cfg = slaConfig(p.config ?? undefined);
      return slaState(cfg, slaElapsed(row, cfg, now));
    }
    case "status_history": return historyMinutes(historyOfRow(row, p.id));
    case "vote": return Array.isArray(v) ? v.length : null;
    case "color": case "icon": case "barcode": return typeof v === "string" && v ? v : null;
    default: return v;
  }
}
/** The same for a formula: a number or text (null when empty). */
export function moreFormula(row: RowLike, p: { id: string; type: string; config?: PropConfig | null }, now = NOW()): number | string | null {
  if (p.type === "sla") return slaElapsed(row, slaConfig(p.config ?? undefined), now); // minutes, so a formula can compare it with a target
  const v = moreValue(row, p, now);
  if (p.type === "verification" || p.type === "approval" || p.type === "sla") return typeof v === "string" ? stateName(p.type as MoreType, v) : null;
  if (p.type === "signature") return obj(row.props?.[p.id]) ? "Signed" : null;
  return typeof v === "number" || typeof v === "string" ? v : null;
}

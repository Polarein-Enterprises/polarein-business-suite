/*
 * 7.2.11 Forms (TB-11): pure validation, rate-limit, honeypot and payload cleaning for public & internal forms.
 */
import { zonedToUtc } from "./reminders";
import { z } from "zod";
import { MAX_UPLOAD_BYTES } from "./files";
import { cleanValue } from "./db-props";
import { nextOccurrence } from "./recurrence";
import { dateIn } from "./views/apply";
import { isMore } from "./props/more";
import { REGISTRY } from "./props/registry";
import type { Prop } from "./props/types";

export type FormFieldConfig = {
  propId: string;
  label?: string;
  help?: string;
  required?: boolean;
  hidden?: boolean;
  defaultValue?: unknown;
};

export const formFieldSchema = z.object({
  propId: z.string().min(1).max(64),
  label: z.string().trim().max(120).optional(),
  help: z.string().trim().max(300).optional(),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
});

/** Redirect after sending: https only. */
export const httpsUrl = z.string().trim().max(2000).refine((u) => {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}, "The address must start with https://.");

export const formUpdateSchema = z.object({
  name: z.string().trim().min(1, "Give the form a name.").max(80).optional(),
  title: z.string().trim().min(1, "Give the form a title.").max(120),
  description: z.string().trim().max(2000).nullable().optional(),
  thankYou: z.string().trim().min(1, "Give a thank-you message.").max(500),
  fields: z.array(formFieldSchema).max(50),
  enabled: z.boolean().optional(),
  notifyOwners: z.boolean().optional(),
  status: z.enum(["draft", "open", "closed"]).optional(),
  access: z.enum(["members", "public", "chosen"]).optional(),
  chosenUserIds: z.array(z.uuid()).max(100, "Choose at most 100 people.").optional(),
  opensAt: z.string().datetime({ offset: true }).nullable().optional(),
  opensRepeat: z.enum(["daily", "weekly", "monthly"]).nullable().optional(),
  submitLabel: z.string().trim().min(1, "Give the button some text.").max(30).optional(),
  redirectUrl: httpsUrl.nullable().optional(),
  acceptUntil: z.string().datetime({ offset: true }).nullable().optional(),
  maxSubmissions: z.number().int().min(1, "Close after at least 1 answer.").nullable().optional(),
  rowTemplateId: z.uuid().nullable().optional(),
  notifyUserIds: z.array(z.uuid()).max(20, "Tell at most 20 people.").optional(),
});

export const FORM_CLOSED = "This form is no longer taking answers.";
/** Public forms: 100 answers per address per day (the per-minute cap is FORM_RATE); an answer sooner than 3 s after the page loaded is spam. */
export const FORM_DAILY_PER_IP = 100;
export const FORM_MIN_FILL_MS = 3000;
export const FORM_MAX_FILES = 5;

/** Open: status open, not past its date, under its answer limit. A table in Trash closes it too (`tableDeleted`). */
export function formIsOpen(f: { status: string; acceptUntil: Date | null; maxSubmissions: number | null; submissionsCount: number }, opts: { now?: Date; tableDeleted?: boolean } = {}): boolean {
  const now = opts.now ?? new Date();
  if (opts.tableDeleted || f.status !== "open") return false;
  if (f.acceptUntil && f.acceptUntil <= now) return false;
  return f.maxSubmissions === null || f.submissionsCount < f.maxSubmissions;
}

/** Honeypot filled, or the answer came too fast (a missing load time counts as too fast). */
export const isSpamAnswer = (honeypot: unknown, loadedAt: unknown, now = Date.now()) =>
  isHoneypotTripped(honeypot) || typeof loadedAt !== "number" || !Number.isFinite(loadedAt) || now - loadedAt < FORM_MIN_FILL_MS;

/** Per-IP and per-form submission caps, per fixed one-minute window (counted in Postgres: form_rate_limits). */
export const FORM_RATE = { perIp: 10, perForm: 60, windowMs: 60_000 };

/**
 * The client address to rate-limit on, or null when we can't know it. X-Forwarded-For is set by whoever sent
 * the request (Next only fills it in when it's missing), so it counts only behind our own proxy: TRUST_PROXY =
 * the number of proxies in front of us ("true" = 1), and the client is that many entries from the right.
 * Without it there's no per-IP key and only the per-form cap applies.
 */
export function clientIp(headers: Headers, trustProxy = process.env.TRUST_PROXY): string | null {
  const hops = trustProxy === "true" ? 1 : Number(trustProxy) || 0;
  if (hops < 1) return null;
  const list = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list[Math.max(0, list.length - hops)] ?? headers.get("x-real-ip")?.trim() ?? null;
}

/**
 * True if this submission is within the caps. `hit` adds one to a bucket's count for the window and returns the
 * new count (an upsert in the route). The per-IP bucket is checked first so one noisy client doesn't use up
 * the form's shared allowance with rejected attempts.
 */
export async function checkFormRateLimit(
  keys: { ipHash: string | null; formId: string },
  hit: (bucket: string, windowStart: Date) => Promise<number>,
  now = Date.now(),
): Promise<boolean> {
  const windowStart = new Date(Math.floor(now / FORM_RATE.windowMs) * FORM_RATE.windowMs);
  if (keys.ipHash && (await hit(`ip:${keys.ipHash}:${keys.formId}`, windowStart)) > FORM_RATE.perIp) return false;
  return (await hit(`form:${keys.formId}`, windowStart)) <= FORM_RATE.perForm;
}

/** Public forms, whatever the client address (which is unknown without TRUST_PROXY): answers and stored upload bytes per form per UTC day. */
export const FORM_DAILY = { perForm: 500, uploadMiB: 500 };
const MIB = 1024 * 1024;
/**
 * Counts one answer, or `uploadBytes` of uploads, against the form's daily cap; false once it is over.
 * The bucket's window starts at the *next* midnight UTC, so the 5-minute sweeps of old windows (rate-limit.ts,
 * form-submit.ts) leave it alone until the day is over. Uploads are counted in whole MiB (hit adds one per call).
 */
export async function checkFormDaily(
  kind: "rows" | "bytes",
  formId: string,
  uploadBytes: number,
  hit: (bucket: string, windowStart: Date) => Promise<number>,
  now = Date.now(),
): Promise<boolean> {
  const windowStart = new Date((Math.floor(now / 86_400_000) + 1) * 86_400_000);
  if (kind === "rows") return (await hit(`day:${formId}`, windowStart)) <= FORM_DAILY.perForm;
  let count = 0;
  for (let i = 0; i < Math.ceil(uploadBytes / MIB); i++) count = await hit(`dayMiB:${formId}`, windowStart);
  return count <= FORM_DAILY.uploadMiB;
}

/** The body, erroring with TooLargeError once more than `max` bytes have streamed (Content-Length isn't trusted). */
export class TooLargeError extends Error {}
export class BusyError extends Error {}

/**
 * A shared allowance of bytes held at once. Each reader takes what it has received and releases it all when done.
 * ponytail: per process. One web server today; with several, each has its own allowance.
 */
export function byteBudget(max: number) {
  let used = 0;
  return () => {
    let mine = 0;
    let done = false;
    return {
      take(n: number): boolean {
        if (done || used + n > max) return false;
        used += n;
        mine += n;
        return true;
      },
      release(): void {
        used -= mine;
        mine = 0;
        done = true;
      },
    };
  };
}

/** A public form's upload limit is never above the default, whatever the organisation allows its own people. */
export function formUploadLimit(access: string, org: { mb: number; bytes: number }): { mb: number; bytes: number } {
  return access === "public" && org.bytes > MAX_UPLOAD_BYTES ? { mb: MAX_UPLOAD_BYTES / 1024 / 1024, bytes: MAX_UPLOAD_BYTES } : org;
}
export function capStream(body: ReadableStream<Uint8Array>, max: number, take?: (bytes: number) => boolean): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        seen += chunk.byteLength;
        if (seen > max) ctl.error(new TooLargeError(`Submission exceeds ${Math.round(max / 1024 / 1024)} MB.`));
        else if (take && !take(chunk.byteLength)) ctl.error(new BusyError("Too many uploads at once."));
        else ctl.enqueue(chunk);
      },
    }),
  );
}

/** File types a public form accepts: images, PDF, office documents, plain text and CSV, zip. */
export const FORM_UPLOAD_EXT = ["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "txt", "csv", "zip"];
const UPLOAD_EXT = new Set(FORM_UPLOAD_EXT);
const UPLOAD_MIME = /^(image\/(png|jpeg|gif|webp|avif|heic|heif)|application\/(pdf|zip|x-zip-compressed|msword|rtf|vnd\.ms-[a-z.-]+|vnd\.openxmlformats-officedocument\.[a-z.-]+|vnd\.oasis\.opendocument\.[a-z.-]+|octet-stream)|text\/(plain|csv|rtf))$/;
const ascii = (b: Uint8Array, n: number) => String.fromCharCode(...b.subarray(0, n));

/** Checks the name, the stored type (src/lib/files.ts resolveMime) and the first bytes. Refuses HTML, SVG and programs. */
export function isAllowedFormUpload(name: string, mime: string, bytes: Uint8Array): boolean {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (!ext || !UPLOAD_EXT.has(ext) || !UPLOAD_MIME.test(mime)) return false;
  const head = ascii(bytes, Math.min(bytes.length, 512));
  if (head.startsWith("MZ") || head.startsWith("\x7fELF") || /^(\xfe\xed\xfa|\xcf\xfa\xed\xfe|\xca\xfe\xba\xbe|#!)/.test(head)) return false;
  return !/^[\s\ufeff]*<(!doctype|html|svg|\?xml|script|head|body|iframe)/i.test(head);
}

/** URL values from a public form: http, https and mailto only. A bare "example.com" gets https://. */
export function cleanFormUrl(raw: string): string | null {
  const s = raw.trim();
  const scheme = s.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
  if (!scheme) return /^[^\s/]+\.[^\s/]+/.test(s) ? `https://${s}` : null;
  return scheme === "http" || scheme === "https" || scheme === "mailto" ? s : null;
}

export function isHoneypotTripped(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

// person: a public form would list the workspace's people to anyone with the link.
const UNSUPPORTED_FORM_TYPES = new Set(["person", "formula", "rollup", "relation", "button", "subtable", "created_time", "created_by", "edited_time", "edited_by", "unique_id", "verification", "approval", "sla", "status_history", "signature", "vote"]);

/** Person questions only on members forms (a public link would list the workspace's people). */
export type FormAccess = "members" | "public" | "chosen";
export function isFormEligibleProp(prop: Pick<Prop, "type">, access: FormAccess = "public"): boolean {
  return (prop.type === "person" && access !== "public") || !UNSUPPORTED_FORM_TYPES.has(prop.type);
}

/**
 * Select, status and multi-select values as option ids. An option's name (any case) maps to its id, so a
 * hidden pre-fill saved as a typed label ("High") still works. Anything else is left for cleanValue to refuse.
 */
export function optionValue(p: Prop, v: unknown): unknown {
  if (p.type !== "select" && p.type !== "status" && p.type !== "multi_select") return v;
  const isId = (s: string) => p.options.some((o) => o.id === s);
  const one = (s: string) => (isId(s) ? s : (REGISTRY.select.csvIn(p as never, s) as string | null) ?? s);
  if (p.type !== "multi_select") return typeof v === "string" ? one(v) : v;
  if (typeof v === "string") return isId(v) ? [v] : (REGISTRY.multi_select.csvIn(p as never, v) ?? v);
  return Array.isArray(v) ? v.map((x) => (typeof x === "string" ? one(x) : x)) : v;
}

/** Validates and cleans a public form submission into `{ title, cells }` ready for DB insert. */
export function buildFormRowPayload(input: {
  fields: FormFieldConfig[];
  props: Prop[];
  submitted: Record<string, unknown>;
  uploadedFiles: Record<string, { name: string; url: string }[]>;
  todayISO: string;
  access?: FormAccess;
}): { ok: true; title: string; cells: Record<string, unknown> } | { ok: false; error: string } {
  const propMap = new Map(input.props.map((p) => [p.id, p]));
  const titleProp = input.props.find((p) => p.type === "title");
  let rowTitle = "";
  const cells: Record<string, unknown> = {};

  for (const f of input.fields) {
    const p = propMap.get(f.propId);
    if (!p || !isFormEligibleProp(p, input.access)) continue;

    let rawVal: unknown = f.hidden ? f.defaultValue : input.submitted[f.propId];
    if (p.type === "files" && !f.hidden) {
      rawVal = input.uploadedFiles[f.propId] ?? [];
    }
    if (rawVal === "@today" && p.type === "date") {
      rawVal = input.todayISO;
    }

    const empty =
      rawVal === undefined ||
      rawVal === null ||
      rawVal === "" ||
      (Array.isArray(rawVal) && rawVal.length === 0) ||
      (p.type === "checkbox" && rawVal !== true && f.required);

    if (f.required && !f.hidden && empty) {
      return { ok: false, error: `${f.label || p.name} is required.` };
    }

    if (p.type === "title") {
      rowTitle = typeof rawVal === "string" ? rawVal.trim().slice(0, 500) : "";
      continue;
    }

    if (rawVal === undefined || rawVal === null || rawVal === "") continue;
    if (p.type === "url") {
      rawVal = typeof rawVal === "string" ? cleanFormUrl(rawVal) : null;
      if (!rawVal) return { ok: false, error: `${f.label || p.name}: use a link starting with http://, https:// or mailto:.` };
    }
    rawVal = optionValue(p, rawVal);
    if (isMore(p.type) && typeof rawVal === "string") rawVal = REGISTRY[p.type].csvIn(p as never, rawVal) ?? rawVal; // numbers, times and places arrive as text
    try {
      const cleaned = cleanValue(p as never, rawVal);
      if (cleaned !== null) cells[p.id] = cleaned;
    } catch (e) {
      return { ok: false, error: `${f.label || p.name}: ${(e as Error).message}` };
    }
  }

  if (!rowTitle && titleProp) {
    const titleField = input.fields.find((f) => f.propId === titleProp.id);
    if (titleField?.required) return { ok: false, error: `${titleField.label || titleProp.name} is required.` };
  }

  return { ok: true, title: rowTitle, cells };
}

const REPEAT_FREQ = { daily: "day", weekly: "week", monthly: "month" } as const;
/**
 * The next time a scheduled form opens after `after`: the same wall time in the workspace's zone on the next day, week or
 * month (recurrence.ts maths; the 31st falls back to a month's last day), across clock changes. Null when it doesn't
 * repeat. A time the clocks skip opens an hour later (zonedToUtc).
 */
export function nextOpening(opensAt: Date, repeat: keyof typeof REPEAT_FREQ | null, after: Date, timeZone = "Asia/Kolkata"): Date | null {
  if (!repeat) return null;
  const start = dateIn(opensAt, timeZone);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(opensAt);
  const series = { rule: { freq: REPEAT_FREQ[repeat], interval: 1 }, start } as const;
  let day: string | null = start;
  for (let i = 0; i < 4000; i++) {
    day = nextOccurrence(series, day);
    if (!day) return null;
    const at = new Date(zonedToUtc(`${day}T${clock}`, timeZone)!.getTime() + (opensAt.getTime() % 60_000)); // seconds kept
    if (at > after) return at;
  }
  return null;
}

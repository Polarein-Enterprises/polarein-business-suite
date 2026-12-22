/*
 * Shared Sentry options for every PBS process (web client/server/edge, collab, realtime). One Sentry project,
 * told apart by the `service` tag. Config comes from the environment only: with no DSN nothing is initialised
 * and nothing is sent. Privacy: no default PII, no request bodies/cookies/headers/query strings, no emails,
 * no Session Replay. Page content, props and salary data are never attached by this app; exception messages
 * are the one thing the SDK carries, so keep sensitive values out of Error messages.
 */
import type { ErrorEvent, Log, init } from "@sentry/nextjs";

type TransactionEvent = Parameters<NonNullable<NonNullable<Parameters<typeof init>[0]>["beforeSendTransaction"]>>[0];

export type Service = "web" | "collab" | "realtime" | "worker";

/** Addresses whose path is itself a secret: public pages and forms, invitations, unsubscribe links. */
const LINK_TOKEN = /\/(s|f|forms|invite|unsubscribe)\/[\w.~%-]{16,}/g;
/** The same secrets carried in a query (sign-in links, the live-audio socket), for free text where queries are kept. */
const QUERY_TOKEN = /([?&](?:t|token)=)[\w.~%-]{16,}/g;
const maskLinks = (s: string) => s.replace(LINK_TOKEN, "/$1/[token]").replace(QUERY_TOKEN, "$1[token]");
/** For text that may hold an address among other words (span names and data). */
const maskText = (s: string) => maskLinks(s.replace(/((?:https?:\/\/|(?<=^|\s)\/)[^\s?#"]*)[?#][^\s"]*/g, "$1"));
const stripQuery = (u: unknown) => (typeof u === "string" ? maskLinks(u.split("?")[0].split("#")[0]) : u);

function scrubData(data: Record<string, unknown> | undefined) {
  for (const [k, v] of Object.entries(data ?? {})) {
    if (/(^|[._])query$/.test(k) && !k.startsWith("db")) delete data![k];
    else if (typeof v === "string") data![k] = maskText(v);
  }
}
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** For any free text: no addresses, no secret links. */
const redact = (s: string) => maskLinks(s.replace(EMAIL, "[email]"));
const redactValue = (v: unknown) => (typeof v === "string" ? redact(v) : v);

/** Removes request data and user identity from an event; used for errors and transactions. */
export function scrubEvent<T extends ErrorEvent | TransactionEvent>(event: T): T {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.query_string;
    if (event.request.url) event.request.url = stripQuery(event.request.url) as string;
  }
  if (event.transaction) event.transaction = maskText(event.transaction);
  scrubData(event.contexts?.trace?.data);
  for (const s of ("spans" in event ? event.spans : undefined) ?? []) {
    if (s.description) s.description = maskText(s.description);
    scrubData(s.data);
  }
  if (event.user) event.user = event.user.id ? { id: String(event.user.id) } : undefined;
  for (const b of event.breadcrumbs ?? []) {
    if (b.data) {
      if ("url" in b.data) b.data.url = stripQuery(b.data.url);
      if ("to" in b.data) b.data.to = stripQuery(b.data.to);
      if ("from" in b.data) b.data.from = stripQuery(b.data.from);
      delete b.data.query;
      // Console breadcrumbs keep what was logged in data.arguments.
      for (const [k, v] of Object.entries(b.data)) b.data[k] = Array.isArray(v) ? v.map(redactValue) : redactValue(v);
    }
    if (typeof b.message === "string") b.message = redact(b.message);
  }
  if (typeof event.message === "string") event.message = redact(event.message);
  if ("logentry" in event && event.logentry?.message) event.logentry.message = redact(event.logentry.message);
  for (const ex of "exception" in event ? event.exception?.values ?? [] : []) if (ex.value) ex.value = redact(ex.value);
  return event;
}

const SENSITIVE_KEY = /password|token|secret|cookie|authorization|salary|ctc|aadhaar|bank|account|ifsc|(^|[^a-z])pan([^a-z]|$)/i;

/** Masks emails and secret links in the message and string attributes; drops attributes whose key looks sensitive. */
export function scrubLog(log: Log): Log {
  log.message = redact(String(log.message));
  if (log.attributes) {
    for (const [k, v] of Object.entries(log.attributes)) {
      if (SENSITIVE_KEY.test(k)) delete log.attributes[k];
      else if (typeof v === "string") log.attributes[k] = redact(v);
    }
  }
  return log;
}

const num = (v: string | undefined) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** `dsn` is passed in because the browser bundle only sees NEXT_PUBLIC_* variables that are written out literally. */
export function sentryOptions(service: Service, dsn: string | undefined, release?: string) {
  const dev = process.env.NODE_ENV === "development";
  return {
    dsn: dsn || undefined,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || (dev ? "development" : "production"),
    ...(release ? { release } : {}),
    sendDefaultPii: false,
    enableLogs: true,
    // "static": whole transactions go through beforeSendTransaction, where requests are scrubbed.
    traceLifecycle: "static" as const,
    tracesSampleRate: num(process.env.SENTRY_TRACES_SAMPLE_RATE) ?? (dev ? 1.0 : 0.1),
    initialScope: { tags: { service } },
    beforeSend: (e: ErrorEvent) => scrubEvent(e),
    beforeSendLog: scrubLog,
    beforeSendTransaction: (e: TransactionEvent) => scrubEvent(e),
  };
}

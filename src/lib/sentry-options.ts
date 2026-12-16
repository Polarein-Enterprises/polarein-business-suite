/*
 * Shared Sentry options for every PBS process (web client/server/edge, collab, realtime). One Sentry project,
 * told apart by the `service` tag. Config comes from the environment only: with no DSN nothing is initialised
 * and nothing is sent. Privacy: no default PII, no request bodies/cookies/headers/query strings, no emails,
 * no Session Replay. Page content, props and salary data are never attached by this app; exception messages
 * are the one thing the SDK carries, so keep sensitive values out of Error messages.
 */
import type { ErrorEvent, init } from "@sentry/nextjs";

type TransactionEvent = Parameters<NonNullable<NonNullable<Parameters<typeof init>[0]>["beforeSendTransaction"]>>[0];

export type Service = "web" | "collab" | "realtime" | "worker";

const stripQuery = (u: unknown) => (typeof u === "string" ? u.split("?")[0].split("#")[0] : u);
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Removes request data and user identity from an event; used for errors and transactions. */
export function scrubEvent<T extends ErrorEvent | TransactionEvent>(event: T): T {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.query_string;
    if (event.request.url) event.request.url = stripQuery(event.request.url) as string;
  }
  if (event.user) event.user = event.user.id ? { id: String(event.user.id) } : undefined;
  for (const b of event.breadcrumbs ?? []) {
    if (b.data) {
      if ("url" in b.data) b.data.url = stripQuery(b.data.url);
      if ("to" in b.data) b.data.to = stripQuery(b.data.to);
      if ("from" in b.data) b.data.from = stripQuery(b.data.from);
      delete b.data.query;
    }
    if (typeof b.message === "string") b.message = b.message.replace(EMAIL, "[email]");
  }
  for (const ex of "exception" in event ? event.exception?.values ?? [] : []) if (ex.value) ex.value = ex.value.replace(EMAIL, "[email]");
  return event;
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
    beforeSendTransaction: (e: TransactionEvent) => scrubEvent(e),
  };
}

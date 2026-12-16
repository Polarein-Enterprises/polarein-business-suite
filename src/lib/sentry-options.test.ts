import assert from "node:assert/strict";
import { test } from "node:test";
import { scrubEvent, scrubLog, sentryOptions } from "./sentry-options";

test("scrubEvent removes bodies, cookies, headers, queries and emails", () => {
  const e = scrubEvent({
    request: { url: "https://x.test/p/1?token=abc", data: { salary: 1 }, cookies: { a: "b" }, headers: { cookie: "x" }, query_string: "token=abc" },
    user: { id: 7, email: "a@b.com", ip_address: "1.2.3.4" },
    breadcrumbs: [{ message: "mail a@b.com", data: { url: "/api?x=1" } }],
    message: "hi a@b.com",
    logentry: { message: "hi a@b.com" },
    exception: { values: [{ value: "failed for a@b.com" }] },
  } as never) as Record<string, any>;
  assert.deepEqual(e.request, { url: "https://x.test/p/1" });
  assert.deepEqual(e.user, { id: "7" });
  assert.equal(e.breadcrumbs[0].message, "mail [email]");
  assert.equal(e.breadcrumbs[0].data.url, "/api");
  assert.equal(e.exception.values[0].value, "failed for [email]");
  assert.equal(e.message, "hi [email]");
  assert.equal(e.logentry.message, "hi [email]");
});

test("no DSN means no dsn option; PII off", () => {
  const o = sentryOptions("collab", "");
  assert.equal(o.dsn, undefined);
  assert.equal(o.sendDefaultPii, false);
  assert.deepEqual(o.initialScope.tags, { service: "collab" });
});

test("scrubLog masks emails and drops sensitive attributes", () => {
  const l = scrubLog({ level: "info", message: "sent to a@b.com", attributes: { to: "a@b.com", n: 3, authToken: "x", salary_band: "y", pan: "z", company: "ok" } } as never);
  assert.equal(l.message, "sent to [email]");
  assert.deepEqual(l.attributes, { to: "[email]", n: 3, company: "ok" });
});

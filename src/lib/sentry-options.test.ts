import assert from "node:assert/strict";
import { test } from "node:test";
import { scrubEvent, sentryOptions } from "./sentry-options";

test("scrubEvent removes bodies, cookies, headers, queries and emails", () => {
  const e = scrubEvent({
    request: { url: "https://x.test/p/1?token=abc", data: { salary: 1 }, cookies: { a: "b" }, headers: { cookie: "x" }, query_string: "token=abc" },
    user: { id: 7, email: "a@b.com", ip_address: "1.2.3.4" },
    breadcrumbs: [{ message: "mail a@b.com", data: { url: "/api?x=1" } }],
    exception: { values: [{ value: "failed for a@b.com" }] },
  } as never) as Record<string, any>;
  assert.deepEqual(e.request, { url: "https://x.test/p/1" });
  assert.deepEqual(e.user, { id: "7" });
  assert.equal(e.breadcrumbs[0].message, "mail [email]");
  assert.equal(e.breadcrumbs[0].data.url, "/api");
  assert.equal(e.exception.values[0].value, "failed for [email]");
});

test("no DSN means no dsn option; PII off", () => {
  const o = sentryOptions("collab", "");
  assert.equal(o.dsn, undefined);
  assert.equal(o.sendDefaultPii, false);
  assert.deepEqual(o.initialScope.tags, { service: "collab" });
});

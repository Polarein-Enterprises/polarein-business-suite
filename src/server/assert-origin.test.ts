import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSameOrigin } from "./assert-origin";

const req = (headers: Record<string, string>) => new Request("http://localhost:3100/api/files", { method: "POST", headers });
const ok = (h: Record<string, string>, env: Record<string, string | undefined> = {}) => assertSameOrigin(req(h), env) === null;

test("same origin and a missing Origin pass; a foreign, null or malformed Origin is refused with 403", async () => {
  assert.ok(ok({ host: "pbs.example.com", origin: "https://pbs.example.com" }));
  assert.ok(ok({ host: "localhost:3100", origin: "http://localhost:3100" }));
  assert.ok(ok({ host: "localhost:3100" })); // old same-origin fetch, no Origin
  assert.ok(ok({ host: "internal:3100", "x-forwarded-host": "pbs.example.com", origin: "https://pbs.example.com" }));
  assert.ok(ok({ host: "internal:3100", origin: "https://pbs.example.com" }, { APP_URL: "https://pbs.example.com/" }));
  for (const origin of ["https://evil.example", "null", "not a url", "https://pbs.example.com.evil.example", "http://localhost:3101"]) {
    const r = assertSameOrigin(req({ host: "pbs.example.com", origin }), {});
    assert.equal(r?.status, 403, origin);
    assert.equal((await r?.json()).code, "FORBIDDEN");
  }
});

test("mutating session routes call the check; webhooks and machine routes do not", async () => {
  const { readFileSync } = await import("node:fs");
  const used = ["databases/import", "files", "meetings/voice", "drive/upload", "pages/import", "meetings/recordings/[id]/chunks"];
  for (const r of used) assert.match(readFileSync(`src/app/api/${r}/route.ts`, "utf8"), /assertSameOrigin\(request\)/, r);
  for (const r of ["google/calendar/notify/[workspaceId]", "forms/[token]/submit", "meetings/phone"]) assert.doesNotMatch(readFileSync(`src/app/api/${r}/route.ts`, "utf8"), /assertSameOrigin/, r);
});

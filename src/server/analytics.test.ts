/* 5B: a page view is one row per person, page and day; opening again the same day counts up that row. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordPageView, viewDay } from "./analytics";

const P = "11111111-1111-1111-1111-111111111111";
const U = "22222222-2222-2222-2222-222222222222";

test("views on the same day share a key; the next day gets a new one", () => {
  assert.equal(viewDay(new Date("2026-12-14T00:00:01Z")), "2026-12-14");
  assert.equal(viewDay(new Date("2026-12-14T23:59:59Z")), "2026-12-14");
  assert.equal(viewDay(new Date("2026-12-15T00:00:00Z")), "2026-12-15");
});

test("the view upsert de-dupes on (page, person, day) and counts up instead", () => {
  const q = recordPageView(U, P, new Date("2026-12-14T10:00:00Z")).toSQL();
  assert.match(q.sql, /^insert into "page_views" \("page_id", "user_id", "day", "count"\) values/);
  assert.match(q.sql, /on conflict \("page_id","user_id","day"\) do update set "count" = "page_views"\."count" \+ 1/);
  assert.deepEqual(q.params.slice(0, 3), [P, U, "2026-12-14"]);
});

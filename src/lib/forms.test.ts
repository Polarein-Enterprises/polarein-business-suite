import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop } from "@/lib/props/types";
import { buildFormRowPayload, checkFormRateLimit, clearFormRateLimitsForTest, formUpdateSchema, isHoneypotTripped } from "./forms";

const mk = (part: Pick<Prop, "id" | "name" | "type"> & Partial<Prop>): Prop => ({ options: [], config: {}, description: null, ...part });

test("PBS-7.2.11 form schema, rate limit and honeypot validate cleanly", () => {
  clearFormRateLimitsForTest();
  assert.equal(isHoneypotTripped(""), false);
  assert.equal(isHoneypotTripped("spam bot"), true);

  for (let i = 0; i < 10; i++) assert.equal(checkFormRateLimit("1.2.3.4:tok", 1000 + i), true);
  assert.equal(checkFormRateLimit("1.2.3.4:tok", 2000), false);
  assert.equal(checkFormRateLimit("1.2.3.4:tok", 70_000), true);

  const ok = formUpdateSchema.safeParse({
    title: "Client Intake",
    thankYou: "Received!",
    fields: [{ propId: "name", required: true }],
  });
  assert.equal(ok.success, true);
});

test("PBS-7.2.11 buildFormRowPayload enforces required fields, applies hidden pre-fills and attaches uploaded files", () => {
  const props: Prop[] = [
    mk({ id: "title", name: "Name", type: "title" }),
    mk({ id: "email", name: "Email", type: "email" }),
    mk({ id: "status", name: "Status", type: "status", options: [{ id: "new", name: "New", color: "blue" }] }),
    mk({ id: "dt", name: "Submitted", type: "date" }),
    mk({ id: "att", name: "Attachment", type: "files" }),
  ];
  const fields = [
    { propId: "title", required: true },
    { propId: "email", required: true },
    { propId: "status", hidden: true, defaultValue: "new" },
    { propId: "dt", hidden: true, defaultValue: "@today" },
    { propId: "att" },
  ];

  const missing = buildFormRowPayload({
    fields,
    props,
    submitted: { title: "Alice" },
    uploadedFiles: {},
    todayISO: "2026-12-14",
  });
  assert.equal(missing.ok, false);

  const good = buildFormRowPayload({
    fields,
    props,
    submitted: { title: "Alice", email: "alice@example.com" },
    uploadedFiles: { att: [{ name: "brief.pdf", url: "/api/files/11111111-1111-4111-8111-111111111111" }] },
    todayISO: "2026-12-14",
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.title, "Alice");
    assert.equal(good.cells.email, "alice@example.com");
    assert.equal(good.cells.status, "new");
    assert.equal(good.cells.dt, "2026-12-14");
    assert.equal((good.cells.att as { name: string }[])[0].name, "brief.pdf");
  }
});

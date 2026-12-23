import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxHref } from "../inbox";
import { isOwnIncoming, noticeLink } from "./links";

const id = "0b5a6a6e-1111-4222-8333-944444444444";

test("workflow notices lead to their screens, and only to those", () => {
  assert.equal(noticeLink("workflow.approval", { step_id: id }), `/approvals/${id}`);
  assert.equal(noticeLink("workflow.broken", { workflow_id: id }), `/settings/organisation/workflows/${id}`);
  assert.equal(noticeLink("workflow.approval", { step_id: "../../x" }), null);
  assert.equal(noticeLink("alert.fired", { step_id: id }), null);
  const note = { kind: "review", pageId: "", pageTitle: "", actorName: null };
  assert.equal(inboxHref({ ...note, detail: { href: `/approvals/${id}` } }), `/approvals/${id}`);
  assert.equal(inboxHref({ ...note, detail: { href: "//evil.example/approvals" } }), "/inbox");
});

test("an address of this app's own incoming webhooks is seen however it is spelled", () => {
  const app = "https://pbs.example.com";
  for (const u of ["https://pbs.example.com/api/connectors/webhook/abc", "https://PBS.example.com.:443//api/connectors//webhook/abc", "https://pbs.example.com:8443/api/%63onnectors/webhook/abc?x=1"]) assert.equal(isOwnIncoming(u, app), true, u);
  for (const u of ["https://hooks.example.com/api/connectors/webhook/abc", "https://pbs.example.com/other", "not a url"]) assert.equal(isOwnIncoming(u, app), false, u);
});

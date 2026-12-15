import assert from "node:assert/strict";
import { test } from "node:test";
import { qrMatrix } from "../qr";
import { calculate } from "../views/apply";
import { kindOf } from "../views/spec";
import { code39Bars, historyText, mapsUrl, moreFormula, moreValue, parseTime, slaConfig, slaElapsed, slaState, spanText, statusHistory, trust, voteToggled, wallMs } from "./more";
import { defaultOptions, REGISTRY, type AnyProp, type AnyRow } from "./registry";
import type { PropConfig, PropType } from "./types";

const prop = (type: PropType, config: PropConfig = {}, extra: Partial<AnyProp> = {}): AnyProp => ({ id: "p", name: "Col", type, options: defaultOptions(type), config, description: null, ...extra });
const R = REGISTRY;
const NOW = new Date("2026-12-15T10:00:00Z");

test("rating: whole numbers up to max, 0 clears, text, csv", () => {
  const p = prop("rating", { rating: { max: 10, icon: "heart" } });
  assert.equal(R.rating.clean(p, 7), 7);
  assert.equal(R.rating.clean(p, 0), null);
  assert.throws(() => R.rating.clean(p, 11));
  assert.throws(() => R.rating.clean(p, 2.5));
  assert.throws(() => R.rating.clean(prop("rating"), 6)); // default is out of 5
  assert.equal(R.rating.text(p, 7), "7/10");
  assert.equal(R.rating.compare(p, 3, 9) < 0, true);
  assert.equal(R.rating.csvIn(p, "★★★"), 3);
  assert.equal(R.rating.csvIn(p, "4/5"), 4);
  assert.equal(R.rating.csvIn(p, "11"), null);
});

test("progress: 0-100, bar or ring, read from a source column, refuses typing when computed", () => {
  const p = prop("progress");
  assert.equal(R.progress.clean(p, 42.5), 42.5);
  assert.throws(() => R.progress.clean(p, 101));
  assert.equal(R.progress.text(p, 40), "40%");
  assert.equal(R.progress.csvIn(p, "75%"), 75);
  assert.equal(R.progress.csvIn(p, "175"), null);
  const sourced = prop("progress", { progress: { display: "ring", source: "r" } });
  assert.throws(() => R.progress.clean(sourced, 10));
  assert.equal(R.progress.read({ id: "x", title: "", props: {}, computed: { r: 66.666 } }, sourced), 66.67);
  assert.equal(R.progress.read({ id: "x", title: "", props: { r: true } }, sourced), 100);
  assert.equal(R.progress.read({ id: "x", title: "", props: { p: 30 } }, p), 30);
});

test("currency: amount per column or per cell, locale format, csv, totals per currency", () => {
  const col = prop("currency", { currency: { code: "USD", perCell: false, grouping: "international" } });
  assert.equal(R.currency.clean(col, 1234.5), 1234.5);
  assert.equal(R.currency.clean(col, { a: 9, c: "EUR" }), 9); // the column has one currency
  assert.equal(R.currency.text(col, 1234.5), "$1,234.50");
  assert.equal(R.currency.csvIn(col, "$12.5"), 12.5);
  const cell = prop("currency", { currency: { code: "INR", perCell: true } });
  assert.deepEqual(R.currency.clean(cell, 50), { a: 50, c: "INR" });
  assert.deepEqual(R.currency.clean(cell, { a: 5, c: "USD" }), { a: 5, c: "USD" });
  assert.throws(() => R.currency.clean(cell, { a: 5, c: "dollars" }));
  assert.equal(R.currency.text(cell, { a: 1200, c: "INR" }), "₹1,200.00");
  assert.equal(R.currency.csvOut(cell, { a: 5, c: "USD" }), "5 USD");
  assert.deepEqual(R.currency.csvIn(cell, "12 EUR"), { a: 12, c: "EUR" });
  assert.equal(R.currency.compare(cell, { a: 1, c: "INR" }, { a: 2, c: "USD" }) < 0, true);
  const rows = [{ a: 1200, c: "INR" }, { a: 50, c: "USD" }, { a: 300, c: "INR" }].map((v) => ({ id: "r", title: "", props: { p: v } }));
  assert.equal(calculate("sum", rows as never, cell as never, { now: NOW } as never), "₹1,500.00 · $50.00");
  assert.equal(calculate("sum", rows.slice(0, 1) as never, prop("currency", { currency: { code: "INR", perCell: false } }) as never, { now: NOW } as never), 1200);
});

test("time of day: parses 12 and 24 hour input, formats by column", () => {
  assert.equal(parseTime("9:30 pm"), "21:30");
  assert.equal(parseTime("21:30"), "21:30");
  assert.equal(parseTime("9pm"), "21:00");
  assert.equal(parseTime("12am"), "00:00");
  assert.equal(parseTime("24:00"), null);
  assert.equal(parseTime("13pm"), null);
  const p12 = prop("time", { time: { hour12: true } });
  assert.equal(R.time.clean(p12, "7:05 am"), "07:05");
  assert.throws(() => R.time.clean(p12, "noon"));
  assert.equal(R.time.text(p12, "21:30"), "9:30 PM");
  assert.equal(R.time.text(prop("time", { time: { hour12: false } }), "21:30"), "21:30");
  assert.equal(R.time.compare(p12, "09:00", "18:00") < 0, true);
  assert.equal(R.time.csvIn(p12, "6pm"), "18:00");
});

test("place: address with optional coordinates, maps link, csv", () => {
  const p = prop("place");
  assert.deepEqual(R.place.clean(p, { address: " 12 MG Road ", lat: "12.97", lng: 77.59 }), { address: "12 MG Road", lat: 12.97, lng: 77.59 });
  assert.deepEqual(R.place.clean(p, "Pune"), { address: "Pune" });
  assert.throws(() => R.place.clean(p, { address: "x", lat: 95, lng: 0 }));
  assert.throws(() => R.place.clean(p, { address: "x", lat: 10 })); // both or neither
  assert.equal(R.place.clean(p, { address: "" }), null);
  assert.equal(R.place.text(p, { address: "Pune" }), "Pune");
  assert.equal(R.place.text(p, { address: "", lat: 1, lng: 2 }), "1, 2");
  assert.match(mapsUrl({ address: "12 MG Road, Bengaluru" })!, /query=12%20MG%20Road%2C%20Bengaluru$/);
  assert.match(mapsUrl({ address: "x", lat: 12.5, lng: 77.5 })!, /query=12\.5%2C77\.5$/);
  assert.equal(mapsUrl({ address: "" }), null);
  assert.equal(R.place.csvOut(p, { address: "Pune", lat: 18.5, lng: 73.8 }), "Pune @18.5,73.8");
  assert.deepEqual(R.place.csvIn(p, "Pune @18.5,73.8"), { address: "Pune", lat: 18.5, lng: 73.8 });
});

test("verification: unverified, verified, expired by the column's period", () => {
  const p = prop("verification", { verification: { expiryDays: 30 } });
  const v = trust({ by: "u1", at: "2026-12-01T00:00:00.000Z", owner: "u2" });
  assert.deepEqual(R.verification.clean(p, v), { by: "u1", at: "2026-12-01T00:00:00.000Z", owner: "u2" });
  assert.throws(() => R.verification.clean(p, { by: "u1", at: "2026-12-01T00:00:00.000Z" }), /own cell/); // not stamped by the server
  assert.equal(R.verification.clean(p, null), null);
  const at = (d: string) => ({ id: "r", title: "", props: { p: { by: "u1", at: d } } });
  assert.equal(moreValue(at("2026-12-01T00:00:00Z"), p, NOW), "verified");
  assert.equal(moreValue(at("2026-10-01T00:00:00Z"), p, NOW), "expired");
  assert.equal(moreValue({ id: "r", title: "", props: {} }, p, NOW), "unverified");
  assert.equal(moreValue(at("2020-01-01T00:00:00Z"), prop("verification"), NOW), "verified"); // no expiry set
  assert.equal(R.verification.text(p, v, { people: new Map([["u1", { name: "Asha" }]]), now: NOW }), "Verified by Asha");
  assert.equal(R.verification.compare(p, null, null), 0);
  assert.deepEqual(defaultOptions("verification").map((o) => o.id), ["unverified", "verified", "expired"]);
});

test("approval: pending until an approver decides; states sort and filter as options", () => {
  const p = prop("approval", { approval: { approvers: ["u1"] } });
  const ok = trust({ state: "changes", by: "u1", at: "2026-12-15T10:00:00.000Z", comment: " tighten the scope " });
  assert.deepEqual(R.approval.clean(p, ok), { state: "changes", by: "u1", at: "2026-12-15T10:00:00.000Z", comment: "tighten the scope" });
  assert.throws(() => R.approval.clean(p, { ...ok }), /own cell/);
  assert.throws(() => R.approval.clean(p, trust({ state: "maybe", by: "u1", at: ok.at })));
  assert.equal(moreValue({ id: "r", title: "", props: {} }, p), "pending");
  assert.equal(moreValue({ id: "r", title: "", props: { p: ok } }, p), "changes");
  assert.equal(R.approval.text(p, ok, { people: new Map([["u1", { name: "Asha" }]]) }), "Changes requested by Asha");
  assert.equal(R.approval.compare(p, null, ok) < 0, true);
  assert.equal(moreFormula({ props: { p: { ...ok, state: "approved" } } }, p), "Approved");
  assert.equal(kindOf(p as never), "select");
  assert.deepEqual(defaultOptions("approval").map((o) => o.name), ["Pending", "Approved", "Rejected", "Changes requested"]);
});

test("age / SLA: minutes since a date column or creation, state against the target", () => {
  const cfg = slaConfig({ sla: { from: "created", targetMinutes: 1000, riskPct: 80 } });
  const created = new Date(NOW.getTime() - 900 * 60_000).toISOString();
  assert.equal(slaElapsed({ meta: { createdAt: created } }, cfg, NOW), 900);
  assert.equal(slaState(cfg, 900), "at-risk");
  assert.equal(slaState(cfg, 799), "on-track");
  assert.equal(slaState(cfg, 1000), "breached");
  assert.equal(slaState(cfg, null), null);
  const p = prop("sla", { sla: { from: "d", targetMinutes: 60, riskPct: 80 } });
  const day = { id: "r", title: "", props: { d: "2026-12-15T15:00" } }; // 15:00 IST = 09:30 UTC
  assert.equal(slaElapsed(day, p.config!.sla!, NOW), 30);
  assert.equal(moreValue(day, p, NOW), "on-track");
  assert.equal(moreValue({ id: "r", title: "", props: { d: "2026-12-14" } }, p, NOW), "breached");
  assert.equal(moreValue({ id: "r", title: "", props: {} }, p, NOW), null);
  assert.equal(moreFormula(day, p, NOW), 30);
  assert.equal(R.sla.text(p, 30), "30m of 1h · On track");
  assert.throws(() => R.sla.clean(p, 5)); // computed
  assert.equal(R.sla.compare(p, 5, 9) < 0, true);
  assert.equal(wallMs("2026-12-15T05:30"), Date.parse("2026-12-15T00:00:00Z"));
  assert.equal(spanText(4300), "2d 23h");
  assert.equal(spanText(95), "1h 35m");
  assert.equal(spanText(40), "40m");
});

test("status history: time in each status and cycle time from the transitions", () => {
  const H = 3_600_000;
  const done = (id: string) => id === "done";
  const h = statusHistory(0, "done", [{ from: "todo", to: "doing", at: 2 * H }, { from: "doing", to: "done", at: 7 * H }], 100 * H, done);
  assert.deepEqual(h.per, { todo: 2 * H, doing: 5 * H });
  assert.equal(h.total, 7 * H); // ends when it last entered a Complete status
  assert.equal(h.done, true);
  const open = statusHistory(0, "doing", [{ from: "todo", to: "doing", at: 2 * H }], 10 * H, done);
  assert.deepEqual(open.per, { todo: 2 * H, doing: 8 * H });
  assert.equal(open.total, 10 * H);
  assert.equal(open.done, false);
  const never = statusHistory(0, "todo", [], 3 * H, done); // never changed: its whole life in the current status
  assert.deepEqual(never.per, { todo: 3 * H });
  const reopened = statusHistory(0, "doing", [{ from: "todo", to: "done", at: H }, { from: "done", to: "doing", at: 2 * H }], 4 * H, done);
  assert.equal(reopened.total, 4 * H);
  const p = prop("status_history");
  const row: AnyRow = { id: "r", title: "", props: {}, computed: { p: { ...h, names: { todo: "To do", doing: "Doing" } } } };
  assert.equal(R.status_history.read(row, p), 420);
  assert.equal(moreValue(row, p), 420);
  assert.equal(historyText({ ...h, names: { todo: "To do", doing: "Doing" } }), "7h cycle · To do 2h, Doing 5h");
  assert.throws(() => R.status_history.clean(p, 5));
  assert.equal(R.status_history.read({ id: "r", title: "", props: {} }, p), null);
});

test("color: hex normalised, bad codes refused", () => {
  const p = prop("color");
  assert.equal(R.color.clean(p, "#3B82F6"), "#3b82f6");
  assert.equal(R.color.clean(p, "f00"), "#ff0000");
  assert.throws(() => R.color.clean(p, "blue"));
  assert.equal(R.color.csvIn(p, "nope"), null);
  assert.equal(R.color.compare(p, "#000000", "#ffffff") < 0, true);
});

test("icon: one emoji or symbol", () => {
  const p = prop("icon");
  assert.equal(R.icon.clean(p, "🚀"), "🚀");
  assert.equal(R.icon.clean(p, "👍🏽"), "👍🏽");
  assert.throws(() => R.icon.clean(p, "rocket ship"));
  assert.throws(() => R.icon.clean(p, "<b>"));
});

test("barcode: QR holds up to 271 bytes; Code 39 takes its own alphabet", () => {
  const qr = prop("barcode");
  assert.equal(R.barcode.clean(qr, " https://pbs.test/a "), "https://pbs.test/a");
  assert.throws(() => R.barcode.clean(qr, "x".repeat(272)));
  const c39 = prop("barcode", { barcode: { format: "code39" } });
  assert.equal(R.barcode.clean(c39, "pay-7"), "PAY-7");
  assert.throws(() => R.barcode.clean(c39, "a_b"));
  assert.throws(() => R.barcode.clean(c39, "x".repeat(41)));
  const m = qrMatrix("HELLO")!;
  assert.equal(m.length, 21); // version 1
  assert.equal(m[0][0] && m[0][6] && m[6][0] && m[6][6] && !m[1][1], true); // finder pattern
  assert.equal(qrMatrix("x".repeat(120))!.length, 41); // version 6
  assert.equal(qrMatrix("x".repeat(271))!.length, 57); // version 10
  assert.equal(qrMatrix("x".repeat(272)), null);
  const { bars, width } = code39Bars("A");
  assert.equal(bars.length, 15); // 3 characters (*A*) of 5 bars
  assert.equal(width, 3 * 15 + 2); // each character is 3 wide and 6 narrow elements (15 modules), plus two gaps
});

test("signature: a stamped file reference only", () => {
  const p = prop("signature");
  const sig = { url: "/api/files/0b7d2f5e-6c1a-4a8e-9a43-2f1e9c0d6b11", name: "signature.png", by: "u1", at: "2026-12-15T10:00:00.000Z" };
  assert.throws(() => R.signature.clean(p, sig), /own cell/);
  assert.deepEqual(R.signature.clean(p, trust({ ...sig, extra: 1 })), sig);
  assert.throws(() => R.signature.clean(p, trust({ ...sig, url: "https://evil.test/x.png" })));
  assert.equal(R.signature.text(p, sig, { people: new Map([["u1", { name: "Asha" }]]) }), "Signed by Asha");
  assert.equal(R.signature.clean(p, null), null);
  assert.equal(kindOf(p as never), "none");
  assert.equal(moreFormula({ props: { p: sig } }, p), "Signed");
});

test("vote: a list of voters; a toggle changes only your own id", () => {
  const p = prop("vote");
  assert.deepEqual(R.vote.clean(p, trust(["u1", "u2", "u1"])), ["u1", "u2"]);
  assert.throws(() => R.vote.clean(p, ["u1"]), /own cell/);
  assert.equal(R.vote.clean(p, trust([])), null);
  assert.equal(R.vote.text(p, ["u1", "u2"]), "2");
  assert.equal(R.vote.toFormula(p, ["u1", "u2"]), 2);
  assert.equal(R.vote.compare(p, ["u1"], ["u1", "u2"]) < 0, true);
  assert.equal(voteToggled(["u2"], ["u2", "u1"], "u1"), true);
  assert.equal(voteToggled(["u2", "u1"], ["u2"], "u1"), true);
  assert.equal(voteToggled(["u2"], [], "u1"), false); // removing someone else's vote
  assert.equal(voteToggled([], ["u1", "u3"], "u1"), false); // adding someone else's
  assert.equal(moreValue({ id: "r", title: "", props: { p: ["u1", "u2"] } }, p), 2);
});

test("every new type has a kind for the views, and filter ops and calculations that fit it", () => {
  const kinds: Record<string, string> = { rating: "number", progress: "number", currency: "number", time: "text", place: "text", verification: "select", approval: "select", sla: "select", status_history: "number", color: "text", icon: "text", barcode: "text", signature: "none", vote: "number" };
  for (const [t, k] of Object.entries(kinds)) assert.equal(kindOf({ type: t as PropType, config: {} }), k, t);
  assert.equal(calculate("average", [3, 4, 5].map((n) => ({ id: "r", title: "", props: { p: n } })) as never, prop("rating") as never, { now: NOW } as never), 4);
  assert.equal(calculate("sum", [{ id: "r", title: "", props: { p: ["u1", "u2"] } }, { id: "s", title: "", props: { p: ["u1"] } }] as never, prop("vote") as never, { now: NOW } as never), 3);
});

test("converting a column to a state type gives it its fixed options", () => {
  assert.deepEqual(R.text.convert(prop("text"), "approval", ["x"]).options.map((o) => o.id), ["pending", "approved", "rejected", "changes"]);
  assert.deepEqual(R.text.convert(prop("text"), "status", ["x"]).options.map((o) => o.name), ["x"]);
});

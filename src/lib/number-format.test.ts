import assert from "node:assert/strict";
import { test } from "node:test";
import { fillOf, formatDuration, formatNumber, parseDuration, parseNumber } from "./number-format";

test("currency with Indian grouping", () => {
  assert.equal(formatNumber(1234567.5, { kind: "currency", currency: "INR", decimals: 0, grouping: "indian" }), "₹12,34,568");
  assert.equal(formatNumber(123456, { kind: "currency", currency: "INR", grouping: "indian" }), "₹1,23,456"); // auto decimals
  assert.equal(formatNumber(1234.5, { kind: "currency", currency: "USD", decimals: 2, grouping: "international" }), "$1,234.50");
});

test("percent, commas, international and no grouping", () => {
  assert.equal(formatNumber(0.125, { kind: "percent" }), "12.5%");
  assert.equal(formatNumber(0.5, { kind: "percent", decimals: 0 }), "50%");
  assert.equal(formatNumber(1234567, { kind: "commas", grouping: "international" }), "1,234,567");
  assert.equal(formatNumber(1234567, { kind: "commas" }), "12,34,567");
  assert.equal(formatNumber(1234567, { kind: "currency", currency: "INR", grouping: "none" }), "₹1234567");
  assert.equal(formatNumber(1234567.25), "1234567.25");
  assert.equal(formatNumber(2, { kind: "number", decimals: 2 }), "2.00");
});

test("parse typed numbers and bar fill", () => {
  assert.equal(parseNumber("₹1,23,456.5"), 123456.5);
  assert.equal(parseNumber("50%"), 0.5);
  assert.equal(parseNumber("-3"), -3);
  assert.equal(parseNumber("abc"), null);
  assert.equal(parseNumber(""), null);
  assert.equal(fillOf(50), 0.5);
  assert.equal(fillOf(30, { kind: "number", divideBy: 20 }), 1);
});

test("duration round-trips hh:mm and minutes", () => {
  assert.equal(parseDuration("07:30"), 450);
  assert.equal(formatDuration(450), "07:30");
  assert.equal(formatDuration(parseDuration("7:05")!), "07:05");
  assert.equal(parseDuration("1.5h"), 90);
  assert.equal(parseDuration("45"), 45);
  assert.equal(parseDuration("7:75"), null);
  assert.equal(formatDuration(-90), "-01:30");
  // Anything a person would write for an hour and a half is read, never dropped.
  for (const s of ["1h 30m", "1h30m", "1h30", "1 hr 30 mins", "90m", "90 min", "90", "1.5h", "1.5 hours", "1:30"]) assert.equal(parseDuration(s), 90, s);
  assert.equal(parseDuration("2h"), 120);
  assert.equal(parseDuration("30m"), 30);
  assert.equal(parseDuration("-1h 30m"), -90);
  for (const s of ["", "h", "m", "soon", "1h 30s", "30m 1h", "1.5", "1:30h"]) assert.equal(parseDuration(s), null, s);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { phoneTail, samePhone } from "./phone";

test("a number matches however it is typed", () => {
  for (const typed of ["+91 98765 43210", "098765 43210", "9876543210", "+91-98765-43210", "(0) 98765 43210", "+91 (0) 98765 43210"]) assert.ok(samePhone(typed, "+919876543210") && samePhone(typed, "09876543210"), typed);
  assert.ok(!samePhone("+91 98765 43210", "+449876543210"), "another country's number");
  assert.ok(!samePhone("43210", "+919876543210"), "too short to mean anyone");
  assert.equal(phoneTail("+91 98765 43210"), "6543210");
  assert.equal(phoneTail("12-34"), null);
});

test("Q5: a local number takes the organisation's country code; a cell may hold several numbers or an extension", () => {
  assert.ok(!samePhone("+1 987-654-3210", "98765 43210"), "a foreign number is not the local one");
  assert.ok(samePhone("+1 987-654-3210", "987 654 3210", "1"));
  assert.ok(samePhone("98765 43210 / 91234 56789", "+91 91234 56789"));
  assert.ok(samePhone("+91 91234 56789, +91 98765 43210", "9876543210"));
  assert.ok(samePhone("98765 43210 ext 12", "+919876543210"));
  assert.ok(samePhone("+91 98765 43210 x 4", "09876543210"));
  assert.equal(phoneTail("98765 43210 / 91234 56789"), "6543210");
});

test("R33-5: a number written with + has its country code already", () => {
  assert.ok(!samePhone("+65 9123 4567", "+91 65912 34567"), "Singapore is not India");
  assert.ok(!samePhone("+65 9123 4567", "6591234567"), "nor a local number with the same digits");
  assert.ok(samePhone("+65 9123 4567", "+6591234567"));
  assert.ok(samePhone("+91 98765 43210", "98765 43210"));
});

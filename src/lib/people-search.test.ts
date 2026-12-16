import assert from "node:assert/strict";
import { test } from "node:test";
import { rankPeople } from "./people-search";

const people = [
  { name: "Aman Raj", email: "aman@x.com" },
  { name: "John Smith", email: "js@x.com" },
  { name: "Joan Samuels", email: "joan@x.com" },
];
const t = (p: { name: string; email: string }) => [p.name, p.email];

test("rankPeople", () => {
  assert.equal(rankPeople(people, "  ", t).length, 3); // blank query keeps everyone, in order
  assert.deepEqual(rankPeople(people, "joan", t).map((p) => p.name), ["Joan Samuels"]);
  assert.equal(rankPeople(people, "jsm", t)[0].name, "John Smith"); // letters in order
  assert.deepEqual(rankPeople(people, "zzz", t), []);
  assert.equal(rankPeople(people, "raj", t)[0].name, "Aman Raj"); // substring beats subsequence
});

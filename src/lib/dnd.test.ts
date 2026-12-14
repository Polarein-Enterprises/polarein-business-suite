import assert from "node:assert/strict";
import { test } from "node:test";
import { MEMBER_MIME, PAGE_MIME, PEOPLE_MIME, carries, dropNeighbours, isIdList, isMemberRef, isPageRef, readDrag } from "./dnd";

const dt = (data: Record<string, string>) => ({ types: Object.keys(data), getData: (m: string) => data[m] ?? "" });

test("each drag kind is told apart by its type", () => {
  const people = dt({ [PEOPLE_MIME]: '["a"]' });
  assert.equal(carries(people, PEOPLE_MIME), true);
  assert.equal(carries(people, PAGE_MIME), false);
  assert.equal(carries(people, MEMBER_MIME), false);
  assert.equal(carries(null, PAGE_MIME), false);
});

test("readDrag checks the payload shape", () => {
  assert.deepEqual(readDrag(dt({ [PEOPLE_MIME]: '["a","b"]' }), PEOPLE_MIME, isIdList), ["a", "b"]);
  assert.equal(readDrag(dt({ [PEOPLE_MIME]: '[1]' }), PEOPLE_MIME, isIdList), null);
  assert.equal(readDrag(dt({ [PEOPLE_MIME]: "not json" }), PEOPLE_MIME, isIdList), null);
  assert.equal(readDrag(dt({}), PAGE_MIME, isPageRef), null);
  assert.deepEqual(readDrag(dt({ [PAGE_MIME]: '{"id":"p","title":""}' }), PAGE_MIME, isPageRef), { id: "p", title: "" });
  assert.equal(readDrag(dt({ [PAGE_MIME]: '{"id":"p"}' }), PAGE_MIME, isPageRef), null);
  assert.equal(readDrag(dt({ [MEMBER_MIME]: '{"userId":"u","name":"Ann"}' }), MEMBER_MIME, isMemberRef)?.name, "Ann");
});

test("dropNeighbours gives the two ids the dragged one lands between", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(dropNeighbours(ids, "d", "a", "before"), { beforeId: null, afterId: "a" });
  assert.deepEqual(dropNeighbours(ids, "a", "d", "after"), { beforeId: "d", afterId: null });
  assert.deepEqual(dropNeighbours(ids, "a", "c", "before"), { beforeId: "b", afterId: "c" });
  assert.deepEqual(dropNeighbours(ids, "d", "b", "after"), { beforeId: "b", afterId: "c" });
});

test("dropNeighbours is null when nothing would move", () => {
  const ids = ["a", "b", "c"];
  assert.equal(dropNeighbours(ids, "b", "b", "before"), null);
  assert.equal(dropNeighbours(ids, "b", "c", "before"), null);
  assert.equal(dropNeighbours(ids, "b", "a", "after"), null);
  assert.equal(dropNeighbours(ids, "b", "x", "after"), null);
});

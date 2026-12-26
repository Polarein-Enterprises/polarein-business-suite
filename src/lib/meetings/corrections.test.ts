import assert from "node:assert/strict";
import { test } from "node:test";
import { corrections } from "./corrections";

const pairs = (a: string, b: string) => corrections(a, b).map((c) => `${c.heard}>${c.right}`);

test("a name or short form put right by hand is learned", () => {
  assert.deepEqual(pairs("Venue: 47 client comments done. ITP master tables drafted. It was heavy (two DBs), so a new one.", "Avenue: 47 client comments done. ITC master tables drafted. It was heavy (two GBs), so a new one."), ["Venue>Avenue", "ITP>ITC", "DBs>GBs"]);
  assert.deepEqual(pairs("matlab note taker to polarine ka chaahie", "matlab note taker to Polarein ka chaahie"), ["polarine>Polarein"]);
});

test("new text, another person, date or number teaches nothing", () => {
  for (const [a, b] of [
    ["The banner is due Dec 5 for the client", "The banner is due Dec 6 for the client"],
    ["The plan starts in Jan with a review", "The plan starts in Jun with a review"],
    ["Rohit builds the page today", "Utkarsh builds the page today"],
    ["Kiran builds the page today", "Karan builds the page today"],
    ["@Aman Codes sends the mail today", "@Aman Raj sends the mail today"],
    ["The page is done.", "The page is done. Please Call Meera about Printing tomorrow."],
    ["the page is done now", "The page is done now"],
  ]) assert.deepEqual(pairs(a, b), [], b);
});

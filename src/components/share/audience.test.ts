/* 7.8 GP-14: who can see a page or file, every case, word for word. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { translator } from "@/i18n/translator";
import { audienceLine, type Audience } from "./audience";

const t = translator("en", "drive.audience") as never as Parameters<typeof audienceLine>[0];
const one = { company: "Vareeka Jewels", count: 2 };
const two = { company: "Acme", count: 1 };
const tail = " A file in Drive keeps your Drive sharing, not PBS's.";
const s = (clients: Audience["clients"], publicLink: boolean): Audience => ({ clients, groups: 0, publicLink });

test("audience sentences", () => {
  const cases: [Audience | null, string | null, string | null][] = [
    [null, null, null],
    [s([], false), null, null],
    [s([one], false), "Visible outside the firm: Vareeka Jewels (2 people).", "This page is visible to Vareeka Jewels (2 people)."],
    [s([], true), "Visible outside the firm: Public link on.", "This page is visible to Public link on."],
    [s([one, two], true), "Visible outside the firm: Vareeka Jewels (2 people), Acme (1 person). Public link on.", "This page is visible to Vareeka Jewels (2 people), Acme (1 person). Public link on."],
  ];
  for (const [input, banner, drive] of cases) {
    assert.equal(audienceLine(t, input), banner);
    assert.equal(audienceLine(t, input, "drive"), drive === null ? null : drive + tail);
  }
});

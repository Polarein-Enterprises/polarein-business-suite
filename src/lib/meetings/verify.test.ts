import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNotes } from "./prompt";
import { changeCounts, meetingDay, resolveDue, skeleton, verifyNotes } from "./verify";

// Wednesday 23 Dec 2026, 10:00 in India.
const HELD = new Date("2026-12-23T04:30:00Z");
const TZ = "Asia/Kolkata";
const WED = "2026-12-23";

const segs = (lines: string[]) =>
  lines.map((l, i) => {
    const at = l.indexOf(": ");
    return { id: `s${i + 1}`, speaker: l.slice(0, at), text: l.slice(at + 2) };
  });
type Item = { text: string; owner_name?: string | null; due_text?: string | null; due_date?: string | null; detail?: string | null; segment_ids?: string[] };
function check(lines: string[], more: { items?: Item[]; decisions?: string[]; heading?: string; bullet?: string; points?: { text: string; sub?: string[] }[]; typed?: string[]; attendees?: string[]; heldAt?: Date; timeZone?: string }) {
  const segments = segs(lines);
  const refs = new Map(segments.map((s, i) => [`t${i + 1}`, s.id]));
  const parsed = parseNotes(
    {
      summary: "Summary.",
      headlines: [{ heading: more.heading ?? "Work goes on", bullets: [{ text: more.bullet ?? "Nothing new", segment_ids: ["t1"] }] }],
      action_items: (more.items ?? []).map((a) => ({ segment_ids: ["t1"], ...a })),
      decisions: (more.decisions ?? []).map((text) => ({ text, segment_ids: ["t1"] })),
      open_questions: [],
      discussion: more.points ? [{ topic: "Details", points: more.points.map((p) => ({ ...p, segment_ids: ["t1"] })) }] : [],
    },
    refs,
  );
  const out = verifyNotes(parsed, { segments, noteTexts: (more.typed ?? []).map((text) => ({ text })), attendees: more.attendees ?? [], heldAt: more.heldAt ?? HELD, timeZone: more.timeZone ?? TZ });
  return { ...out, parsed, a: out.notes.actionItems };
}

test("meetingDay is the day where the meeting was held", () => {
  assert.equal(meetingDay(new Date("2026-12-23T18:00:00Z"), "Asia/Kolkata"), "2026-12-23"); // 23:30
  assert.equal(meetingDay(new Date("2026-12-23T18:45:00Z"), "Asia/Kolkata"), "2026-12-24"); // 00:15
  assert.equal(meetingDay(new Date("2026-12-23T03:00:00Z"), "America/Los_Angeles"), "2026-12-22");
  assert.equal(meetingDay(new Date("2026-12-31T20:00:00Z"), "Asia/Kolkata"), "2027-01-01");
  assert.equal(meetingDay(new Date("2026-12-23T18:00:00Z"), "Not/AZone"), "2026-12-23"); // falls back to UTC
});

test("resolveDue: phrases with one answer", () => {
  const cases: [string, string][] = [
    ["Friday", "2026-12-25"], ["by Friday", "2026-12-25"], ["Friday tak", "2026-12-25"], ["shukravar tak", "2026-12-25"], ["shukrawar", "2026-12-25"], ["शुक्रवार तक", "2026-12-25"], ["फ्राइडे तक", "2026-12-25"],
    ["this Thursday", "2026-12-24"], ["somvar ko", "2026-12-28"], ["सोमवार", "2026-12-28"], ["ravivar", "2026-12-27"], ["Tue", "2026-12-29"],
    ["today", WED], ["aaj shaam tak", WED], ["आज", WED], ["EOD", WED], ["tonight", WED],
    ["tomorrow", "2026-12-24"], ["kal tak", "2026-12-24"], ["कल सुबह", "2026-12-24"], ["tomorrow morning", "2026-12-24"],
    ["day after tomorrow", "2026-12-25"], ["parso", "2026-12-25"], ["परसों तक", "2026-12-25"],
    ["Monday next week", "2026-12-28"], ["next week Monday", "2026-12-28"], ["agle hafte somvar", "2026-12-28"], ["अगले हफ्ते शुक्रवार", "2027-01-01"], ["next week on Thursday", "2026-12-31"],
    ["25 December", "2026-12-25"], ["Dec 25", "2026-12-25"], ["25th Dec", "2026-12-25"], ["December 25th, 2026", "2026-12-25"], ["25 दिसंबर", "2026-12-25"], ["5 Jan", "2027-01-05"], ["January 5", "2027-01-05"], ["2026-12-30", "2026-12-30"], ["30/12", "2026-12-30"], ["30/12/2026", "2026-12-30"],
    ["the 25th", "2026-12-25"], ["25th", "2026-12-25"], ["5th", "2027-01-05"], ["28 tarikh tak", "2026-12-28"], ["28 तारीख", "2026-12-28"],
    ["in 3 days", "2026-12-26"], ["in two days", "2026-12-25"], ["3 din mein", "2026-12-26"], ["teen din mein", "2026-12-26"], ["2 दिन में", "2026-12-25"], ["in a week", "2026-12-30"], ["within 2 days", "2026-12-25"], ["ek hafte mein", "2026-12-30"],
    ["end of the week", "2026-12-25"], ["by end of week", "2026-12-25"], ["is hafte ke end tak", "2026-12-25"],
    ["end of month", "2026-12-31"], ["month end", "2026-12-31"], ["mahine ke end tak", "2026-12-31"], ["महीने के अंत तक", "2026-12-31"],
    ["EOD Friday", "2026-12-25"], ["Friday, Dec 25", "2026-12-25"], ["Friday this week", "2026-12-25"],
  ];
  for (const [text, day] of cases) assert.equal(resolveDue(text, WED)?.best, day, text);
});

test("resolveDue: two readings give no answer, and other words give nothing", () => {
  for (const text of ["Wednesday", "next Friday", "agle shukravar", "Friday or Monday", "aaj ya kal", "next week", "agle hafte", "this week", "weekend", "Dec 20", "end of next month", "last Friday"]) {
    const r = resolveDue(text, WED);
    assert.ok(r, text);
    assert.equal(r.best, null, text);
  }
  // Counted from today, and a day that is only the anchor of the real one (found by the scoring set: "three days from today" became today).
  for (const [text, day] of [["three days from today", "2026-12-26"], ["in 2 weeks from now", "2027-01-06"], ["teen din baad", "2026-12-26"], ["दो दिन बाद", "2026-12-25"]]) assert.equal(resolveDue(text, WED)?.best, day, text);
  for (const text of ["a week from Friday", "before Thursday", "after Christmas, Monday", "Friday se pehle", "the day before Friday"]) assert.equal(resolveDue(text, WED)?.best, null, text);
  assert.deepEqual(resolveDue("Wednesday", WED)!.accept, ["2026-12-23", "2026-12-30"]);
  assert.deepEqual(resolveDue("next Friday", WED)!.accept, ["2026-12-25", "2027-01-01"]);
  assert.equal(resolveDue("next Wednesday", WED)!.best, "2026-12-30");
  assert.equal(resolveDue("Dec 20", WED)!.past, true);
  assert.equal(resolveDue("yesterday", WED)!.best, "2026-12-22");
  for (const text of ["ASAP", "before the launch", "soon", "after the client replies", "sun lo ek baar", "", "31 Feb", "45th"]) assert.equal(resolveDue(text, WED), null, text);
  // Sunday: "next week" may start tomorrow.
  assert.equal(resolveDue("next week Monday", "2026-12-27")!.best, null);
  // Saturday: the office week's end has passed.
  assert.equal(resolveDue("end of the week", "2026-12-26")!.best, null);
  // A month that ends on a weekend: the last working day is as good.
  assert.deepEqual(resolveDue("month end", "2027-01-20"), { best: "2027-01-31", accept: ["2027-01-31", "2027-01-29"] });
  // The 31st in a month without one.
  assert.equal(resolveDue("31st", "2027-02-10"), null);
  assert.equal(resolveDue("Feb 29", "2027-01-10"), null);
});

test("a wrong date is worked out again from the spoken words", () => {
  const r = check(["Meera: I will send the copy by Friday."], { items: [{ text: "Send the banner copy", owner_name: "Meera", due_text: "Friday", due_date: "2026-12-26" }] });
  assert.equal(r.a[0].dueDate, "2026-12-25");
  assert.equal(r.a[0].dueText, "Friday");
  assert.equal(r.a[0].ownerName, "Meera");
  assert.deepEqual(r.changes, [{ kind: "due_date", before: "2026-12-26", after: "2026-12-25" }]);
  assert.deepEqual(changeCounts(r.changes), { due_date: 1 });
  // Hinglish and Devanagari.
  assert.equal(check(["Ravi: main kal tak bhej dunga"], { items: [{ text: "Send the quote", due_text: "kal tak", due_date: "2026-12-23" }] }).a[0].dueDate, "2026-12-24");
  assert.equal(check(["Ravi: मैं शुक्रवार तक भेज दूंगा"], { items: [{ text: "Send the quote", due_text: "शुक्रवार तक", due_date: "2026-12-24" }] }).a[0].dueDate, "2026-12-25");
  // No date from the model stays no date: only a wrong one is corrected.
  assert.equal(check(["Ravi: done by tomorrow"], { items: [{ text: "Send the quote", due_text: "tomorrow", due_date: null }] }).a[0].dueDate, null);
});

test("a meeting at 23:30 IST counts from that day, not from the UTC one or the next", () => {
  const late = new Date("2026-12-23T18:00:00Z"); // 23:30 on Wed 23 Dec in India
  assert.equal(check(["Ravi: done by tomorrow"], { heldAt: late, items: [{ text: "Send the quote", due_text: "tomorrow", due_date: "2026-12-25" }] }).a[0].dueDate, "2026-12-24");
  const after = new Date("2026-12-23T18:45:00Z"); // 00:15 on Thu 24 Dec in India, still the 23rd in UTC
  assert.equal(check(["Ravi: done by tomorrow"], { heldAt: after, items: [{ text: "Send the quote", due_text: "tomorrow", due_date: "2026-12-24" }] }).a[0].dueDate, "2026-12-25");
  // The same instant in California is the 23rd, a day earlier.
  assert.equal(check(["Ravi: done by tomorrow"], { heldAt: after, timeZone: "America/Los_Angeles", items: [{ text: "Send the quote", due_text: "tomorrow", due_date: "2026-12-25" }] }).a[0].dueDate, "2026-12-24");
});

test("right and unsure deadlines stay as they are", () => {
  const same = (lines: string[], item: Item, typed?: string[]) => {
    const r = check(lines, { items: [item], typed });
    assert.deepEqual(r.notes.actionItems, r.parsed.actionItems, item.due_text ?? item.due_date ?? "");
    assert.deepEqual(r.changes, []);
  };
  same(["Meera: by Friday"], { text: "Send the copy", due_text: "Friday", due_date: "2026-12-25" });
  same(["Meera: next Friday it goes out"], { text: "Send the copy", due_text: "next Friday", due_date: "2027-01-01" });
  same(["Meera: next Friday it goes out"], { text: "Send the copy", due_text: "next Friday", due_date: "2026-12-25" });
  same(["Meera: on Wednesday"], { text: "Send the copy", due_text: "Wednesday", due_date: "2026-12-30" });
  same(["Meera: by the end of the week"], { text: "Send the copy", due_text: "end of the week", due_date: "2026-12-27" });
  same(["Meera: month end tak"], { text: "Send the copy", due_text: "month end", due_date: "2026-12-31" });
  same(["Meera: sometime next week"], { text: "Send the copy", due_text: "next week", due_date: "2026-12-30" });
  same(["Meera: before the launch"], { text: "Send the copy", due_text: "before the launch", due_date: null });
  same(["Meera: jaldi se jaldi"], { text: "Send the copy", due_text: "ASAP", due_date: null });
  // Talk of next week: "Friday" a week on is a fair reading.
  same(["Meera: next week is the review, I will send it by Friday"], { text: "Send the copy", due_text: "Friday", due_date: "2027-01-01" });
  // The spoken day in another script or language resolves to the same day.
  same(["Meera: शुक्रवार तक भेज दूंगी"], { text: "Send the copy", due_text: "Friday", due_date: "2026-12-25" });
  same(["Meera: day after tomorrow pakka"], { text: "Send the copy", due_text: "Dec 25", due_date: "2026-12-25" });
  // A date with no due_text, when the cited line speaks of time.
  same(["Meera: I will send it this week"], { text: "Send the copy", due_text: null, due_date: "2026-12-26" });
  // From the typed notes.
  same(["Meera: I will send it"], { text: "Send the copy", due_text: "Friday", due_date: "2026-12-25" }, ["copy by Friday"]);
  same(["Meera: I will send it"], { text: "Send the copy", due_text: null, due_date: "2026-12-25" }, ["Meera: copy, Friday"]);
  // A past date that was spoken as such.
  same(["Meera: it was due on Dec 20 and is still open"], { text: "Finish the overdue copy", due_text: "Dec 20", due_date: "2026-12-20" });
  same(["Meera: this was due yesterday"], { text: "Finish the overdue copy", due_text: "yesterday", due_date: "2026-12-22" });
  // No deadline at all.
  same(["Meera: I will send it"], { text: "Send the copy", due_text: null, due_date: null });
});

test("a deadline nobody said is dropped", () => {
  // A date alone, with no word of time in the cited line.
  let r = check(["Meera: I will send the copy.", "Ravi: The review is on Friday."], { items: [{ text: "Send the copy", due_text: null, due_date: "2026-12-28" }] });
  assert.equal(r.a[0].dueDate, null);
  assert.deepEqual(r.changes, [{ kind: "due_date_dropped", before: "2026-12-28", after: "-" }]);
  // Words that are nowhere, and no cited line means the same day.
  r = check(["Meera: I will send the copy."], { items: [{ text: "Send the copy", due_text: "Friday", due_date: "2026-12-25" }] });
  assert.equal(r.a[0].dueText, null);
  assert.equal(r.a[0].dueDate, null);
  assert.equal(r.changes[0].kind, "due_dropped");
  // A vague due_text keeps its words; the date invented for it goes.
  r = check(["Meera: I will send the copy before the launch."], { items: [{ text: "Send the copy", due_text: "before the launch", due_date: "2027-01-15" }] });
  assert.equal(r.a[0].dueText, "before the launch");
  assert.equal(r.a[0].dueDate, null);
  // Before the meeting's day without being spoken so.
  r = check(["Meera: I will send the copy sometime next week."], { items: [{ text: "Send the copy", due_text: "next week", due_date: "2026-12-16" }] });
  assert.equal(r.a[0].dueText, "next week");
  assert.equal(r.a[0].dueDate, null);
  r = check(["Meera: I will send the copy this week."], { items: [{ text: "Send the copy", due_text: null, due_date: "2025-12-26" }] });
  assert.equal(r.a[0].dueDate, null);
});

test("an owner must be an attendee, a speaker or named in the words", () => {
  const owner = (lines: string[], name: string, attendees: string[] = [], typed?: string[]) => check(lines, { items: [{ text: "Send the copy", owner_name: name }], attendees, typed }).a[0].ownerName;
  assert.equal(owner(["Meera: I will send it"], "Meera"), "Meera"); // a speaker
  assert.equal(owner(["Speaker 1: Ravi will send it"], "Ravi"), "Ravi"); // named in the text
  assert.equal(owner(["Speaker 1: ravi bhej dega"], "Ravi Menon"), "Ravi Menon");
  assert.equal(owner(["Speaker 1: someone sends it"], "Farah", ["Farah Qureshi (outside the firm)"]), "Farah"); // an attendee
  assert.equal(owner(["Speaker 1: someone sends it"], "Tanvi", [], ["Tanvi - copy"]), "Tanvi"); // typed notes
  assert.equal(owner(["Speaker 1: Kasif will send it"], "Kashif"), "Kashif"); // a close spelling
  assert.equal(owner(["Speaker 1: Siddarth will send it"], "Siddharth"), "Siddharth");
  assert.equal(owner(["Speaker 1: मीरा भेज देगी"], "Meera"), "Meera"); // the other script
  assert.equal(owner(["Speaker 1: सिद्धार्थ भेज देगा"], "Siddharth"), "Siddharth");
  assert.equal(owner(["Speaker 1: Vikram will send it"], "विक्रम"), "विक्रम");
  assert.equal(owner(["Meera: we all send it"], "Everyone"), "Everyone");
  assert.equal(owner(["Meera: the printer will send the proof"], "Printer"), "Printer"); // a role that was said
  assert.equal(owner(["Meera: I will send it", "Ravi: ok"], "Meera, Ravi"), "Meera, Ravi");
  // Invented.
  assert.equal(owner(["Meera: I will send it"], "Zubin"), null);
  assert.equal(owner(["Speaker 1: मीरा भेज देगी"], "Rohit"), null);
  assert.equal(owner(["Meera: I will send it", "Ravi: ok"], "Meera, Zubin"), "Meera");
  assert.equal(owner(["Speaker 2: I will send it"], "Arjun", ["Meera Shah", "Ravi Menon"]), null);
  const r = check(["Meera: I will send it"], { items: [{ text: "Send the copy", owner_name: "Zubin Mehta" }] });
  assert.deepEqual(r.changes, [{ kind: "owner_dropped", before: "Zubin Mehta", after: "-" }]);
  assert.equal(r.a[0].text, "Send the copy");
});

test("skeleton: the same name in both scripts", () => {
  for (const [a, b] of [["Meera", "मीरा"], ["Siddharth", "सिद्धार्थ"], ["Kashif", "काशिफ़"], ["Priya", "प्रिया"], ["Chaitanya", "चैतन्य"], ["Sanjay", "संजय"], ["Vikram", "विक्रम"]]) assert.equal(skeleton(a), skeleton(b), a);
  assert.notEqual(skeleton("Rohit"), skeleton("मीरा"));
});

test("a figure found nowhere is marked once; a spoken one is not", () => {
  const flagged = (lines: string[], text: string, typed?: string[]) => check(lines, { decisions: [text], typed }).notes.decisions[0].text !== text;
  const said = ["Ravi: the new vendor quoted 3200 rupees against 4,200 now, and wants 30 percent advance.", "Meera: budget is one lakh fifty thousand, call at 4:30, about 250 units."];
  for (const ok of [
    "The new vendor costs ₹3,200 against ₹4,200",
    "The advance is 30%",
    "The budget is ₹1,50,000",
    "The budget is ₹1.5 lakh",
    "The budget is 150000 rupees",
    "The budget is 150k",
    "The call is at 4:30 pm",
    "The order is 250 units",
    "Savings are about ₹1,000 per print", // an estimate
    "Savings are ~₹1,000 per print",
    "Three options stay open, 2 of them cheap", // small counts
    "The launch stays on Dec 8", // a date
    "The launch is on the 8th of January 2027",
    "The 2027 plan starts in 2026", // years
    "The 4x4 ft print stays",
    "Version 7.3 goes live",
  ])
    assert.equal(flagged(said, ok), false, ok);
  for (const bad of ["The new vendor costs ₹3,500", "The advance is 40%", "The budget is ₹2 lakh", "The budget is 2,50,000", "The order is 900 units", "The call is at 6 pm", "Costs fall by two crore"]) assert.equal(flagged(said, bad), true, bad);
  // Hindi and Hinglish number words.
  const hindi = ["Ravi: budget dedh lakh hai, aur do sau pachas piece chahiye.", "Meera: साढ़े चार बजे कॉल है, और पचास हज़ार एडवांस."];
  for (const ok of ["The budget is ₹1.5 lakh", "The budget is ₹1,50,000", "The order is 250 pieces", "The call is at 4:30", "The advance is ₹50,000", "The advance is 50k"]) assert.equal(flagged(hindi, ok), false, ok);
  assert.equal(flagged(hindi, "The budget is ₹3 lakh"), true);
  // From the typed notes.
  assert.equal(flagged(["Ravi: the price went up"], "The price is ₹780", ["price 780"]), false);
  assert.equal(flagged(["Ravi: the price went up"], "The price is ₹780"), true);
});

test("the mark goes on the item, once, and before (unverified)", () => {
  const lines = ["Ravi: the price is 3200 rupees."];
  const r = check(lines, {
    heading: "Price rises to ₹9,999",
    bullet: "The vendor wants ₹3,200",
    decisions: ["Pay ₹5,000 now (unverified)", "Pay ₹5,000 and then ₹6,000", "Pay ₹3,200"],
    items: [{ text: "Pay the vendor", detail: "Not more than ₹7,000" }, { text: "Call the vendor" }],
    points: [{ text: "The price changed", sub: ["₹8,000 before"] }, { text: "The price is ₹3,200", sub: ["3200 for one print"] }],
  });
  assert.equal(r.notes.topics[0].title, "Price rises to ₹9,999 (check the figure)");
  assert.equal(r.notes.topics[0].points[0].text, "The vendor wants ₹3,200");
  assert.deepEqual(r.notes.keyPoints.map((k) => k.text), r.notes.topics.flatMap((t) => t.points.map((p) => p.text)));
  assert.deepEqual(r.notes.decisions.map((d) => d.text), ["Pay ₹5,000 now (check the figure) (unverified)", "Pay ₹5,000 and then ₹6,000 (check the figure)", "Pay ₹3,200"]);
  assert.deepEqual(r.a.map((a) => a.text), ["Pay the vendor (check the figure)", "Call the vendor"]);
  assert.deepEqual(r.notes.sections[0].items.map((p) => p.text), ["The price changed (check the figure)", "The price is ₹3,200"]);
  assert.equal(changeCounts(r.changes).figure, 5);
  // A second run changes nothing more.
  const again = verifyNotes(r.notes, { segments: segs(lines), noteTexts: [], attendees: [], heldAt: HELD, timeZone: TZ });
  assert.deepEqual(again.notes, r.notes);
  assert.deepEqual(again.changes, []);
});

test("good notes pass untouched, and nothing is judged without a source", () => {
  const lines = ["Meera: The hero banner is 80 percent done, I will finish it by Friday.", "Ravi: Quotes from both vendors by tomorrow, the new one is at 3200 rupees.", "Meera: Launch stays on 8 January."];
  const r = check(lines, {
    heading: "Hero banner due Dec 25",
    bullet: "@Meera has 80% done",
    decisions: ["The launch stays on Jan 8"],
    items: [
      { text: "Finish the hero banner", owner_name: "Meera", due_text: "Friday", due_date: "2026-12-25", segment_ids: ["t1"] },
      { text: "Collect quotes from both vendors", owner_name: "Ravi", due_text: "tomorrow", due_date: "2026-12-24", segment_ids: ["t2"] },
      { text: "Send the size sheet to the new vendor", owner_name: null, segment_ids: ["t2"] },
    ],
    points: [{ text: "The new vendor quotes ₹3,200", sub: ["80% of the banner is done"] }],
  });
  assert.deepEqual(r.notes, r.parsed);
  assert.deepEqual(r.changes, []);
  // No transcript and no typed notes: nothing to compare with.
  const empty = check([], { items: [{ text: "Pay ₹9,000", owner_name: "Zubin", due_text: "Friday", due_date: "2020-01-01", segment_ids: [] }] });
  assert.deepEqual(empty.notes, empty.parsed);
});

// Review findings, 23 Dec: a right date was changed or dropped for phrases the check only half read.
test("a right date is never changed or dropped: ranges, weeks of a month, month ends, clock times, the other script", () => {
  // [what was said, due_text, the right date(s)]
  const table: [string, string | null, string[]][] = [
    ["I'll send the quote in 3-4 days.", "in 3-4 days", ["2026-12-27", "2026-12-26"]],
    ["2-3 din mein bhej dunga", "2-3 din mein", ["2026-12-26", "2026-12-25"]],
    ["aaj call 5-6 pm ke beech kar lenge", "5-6 pm", [WED]],
    ["aaj 5-6 baje tak bhej dunga", "5-6 baje", [WED]],
    ["launch is in the 1st week of February", "1st week of February", ["2027-02-05", "2027-02-01"]],
    ["2nd week of March tak ho jayega", "2nd week of March", ["2027-03-12"]],
    ["January ke end tak kar denge", "end of January", ["2027-01-31", "2027-01-29"]],
    ["जनवरी के अंत तक कर देंगे", "end of January", ["2027-01-31"]],
    ["I will send it after two days", "after two days", ["2026-12-25"]],
    ["I will send it after two days", null, ["2026-12-25"]],
    ["पच्चीस तारीख तक भेज दूंगा", "25 Dec", ["2026-12-25"]],
    ["पच्चीस तारीख तक भेज दूंगा", "25th", ["2026-12-25"]],
    ["pachees tarikh tak bhej dunga", "25th", ["2026-12-25"]],
    ["पच्चीस दिसंबर को भेजना है", "Dec 25", ["2026-12-25"]],
    ["do teen din mein ho jayega", "do teen din mein", ["2026-12-25", "2026-12-26"]],
    ["दो-तीन दिन में हो जाएगा", "in 2-3 days", ["2026-12-25", "2026-12-26"]],
    ["ek do din mein bhejta hoon", "ek do din mein", ["2026-12-24", "2026-12-25"]],
    ["agle mahine ki 5 tarikh ko payment", "agle mahine ki 5 tarikh", ["2027-01-05"]],
    ["the 5th of next month is the payment day", "5th of next month", ["2027-01-05"]],
    ["we deliver within 2-3 weeks", "within 2-3 weeks", ["2027-01-13", "2027-01-06"]],
    ["1-2 hafte mein de denge", "1-2 hafte mein", ["2027-01-06", "2026-12-30"]],
    ["Friday ya Saturday tak", "Friday ya Saturday", ["2026-12-25", "2026-12-26"]],
    ["kal ya parso bhej dunga", "kal ya parso", ["2026-12-24", "2026-12-25"]],
    ["Tuesday or latest Wednesday", "Tuesday or latest Wednesday", ["2026-12-29", "2026-12-30"]],
    ["15-20 tarikh ke beech aa jayega", "15-20 tarikh", ["2027-01-15", "2027-01-20"]],
    ["5 ya 6 tarikh ko", "5 ya 6 tarikh", ["2027-01-05", "2027-01-06"]],
    ["Q1 mein close karenge", "Q1", ["2027-03-31"]],
    ["next quarter we close it", "next quarter", ["2027-03-31"]],
    ["send it by 10/1", "by 10/1", ["2027-01-10", "2027-10-01"]],
    ["12/30 is the date", "12/30", ["2026-12-30"]],
    ["3/4 of the work is done, the rest by Monday", "Monday", ["2026-12-28"]],
    ["3/4 of the work by Monday", "3/4 of the work by Monday", ["2026-12-28"]],
    ["mid Jan tak", "mid Jan", ["2027-01-15"]],
    ["second half of January", "second half of January", ["2027-01-20"]],
    ["Jan 1st week mein", "Jan 1st week", ["2027-01-07"]],
    ["February mein dekhte hain", "February", ["2027-02-15"]],
    ["the week of 28th", "week of 28th", ["2026-12-30"]],
    ["25th of this month", "25th of this month", ["2026-12-25"]],
    ["is mahine ki 30 tarikh tak", "is mahine ki 30 tarikh", ["2026-12-30"]],
    ["2nd draft by Friday", "2nd draft by Friday", ["2026-12-25"]],
    ["Friday of the 2nd week of January", "Friday of the 2nd week", ["2027-01-15"]],
    ["every Friday we send the report", "every Friday", ["2026-12-25", "2027-01-01"]],
    ["Friday 5pm tak", "Friday 5pm", ["2026-12-25"]],
    ["Friday ko 3 baje", "Friday 3 baje", ["2026-12-25"]],
    ["kal paanch chhe baje tak", "kal 5-6 baje", ["2026-12-24"]],
    ["aaj raat 9 baje tak", "aaj raat 9 baje tak", [WED]],
    ["tomorrow 10:30 sharp", "tomorrow 10:30", ["2026-12-24"]],
    ["10 days lagenge", "10 days", ["2027-01-02"]],
    ["das din ke andar", "das din ke andar", ["2027-01-02"]],
    ["pandrah din mein ho jayega", "pandrah din mein", ["2027-01-07"]],
    ["do hafte baad milte hain", "do hafte baad", ["2027-01-06"]],
    ["two to three days", "two to three days", ["2026-12-25", "2026-12-26"]],
    ["a couple of days", "a couple of days", ["2026-12-25"]],
    ["early next week", "early next week", ["2026-12-28", "2026-12-29"]],
    ["Monday to Wednesday", "Monday to Wednesday", ["2026-12-28", "2026-12-30"]],
    ["अगले महीने की 5 तारीख को", "5 Jan", ["2027-01-05"]],
    ["महीने के अंत तक", "month end", ["2026-12-31"]],
    ["first thing tomorrow", "first thing tomorrow", ["2026-12-24"]],
  ];
  for (const [line, due_text, days] of table)
    for (const due_date of days) {
      const r = check([`Ravi: ${line}`], { items: [{ text: "Send it", due_text, due_date }] });
      assert.deepEqual(r.changes, [], `${line} / ${due_text} / ${due_date}`);
      assert.equal(r.a[0].dueDate, due_date);
      assert.equal(r.a[0].dueText, due_text);
    }
  // None of these has one answer.
  for (const text of ["in 3-4 days", "2-3 din mein", "1st week of February", "2nd week of March", "end of January", "mid Jan", "do teen din mein", "within 2-3 weeks", "15-20 tarikh", "by 10/1", "3/4 of the work", "5 ya 6 tarikh", "every Friday", "Friday of the 2nd week", "2nd draft by Friday"]) assert.equal(resolveDue(text, WED)?.best ?? null, null, text);
  for (const text of ["5-6 pm", "5-6 baje", "Q1", "after two days", "10 days"]) assert.equal(resolveDue(text, WED), null, text);
  assert.ok(resolveDue("in 3-4 days", WED)!.accept.includes("2026-12-27"));
  // The plain ones still have.
  for (const [text, day] of [["Friday 5pm", "2026-12-25"], ["kal 5 baje", "2026-12-24"], ["पच्चीस तारीख तक", "2026-12-25"], ["pachees tarikh", "2026-12-25"], ["पच्चीस दिसंबर", "2026-12-25"], ["agle mahine ki 5 tarikh", "2027-01-05"], ["the 5th of next month", "2027-01-05"], ["pandrah din mein", "2027-01-07"], ["25-12-2026", "2026-12-25"], ["30th tak", "2026-12-30"], ["Friday, 25th", "2026-12-25"]]) assert.equal(resolveDue(text, WED)?.best, day, text);
  // And a wrong date beside a time of day is still corrected.
  assert.equal(check(["Ravi: Friday 5pm tak"], { items: [{ text: "Send it", due_text: "Friday 5pm", due_date: "2026-12-26" }] }).a[0].dueDate, "2026-12-25");
});

test("across scripts an owner or a deadline that cannot be matched stays", () => {
  const owner = (lines: string[], name: string) => check(lines, { items: [{ text: "Send the copy", owner_name: name }] }).a[0].ownerName;
  assert.equal(owner(["Speaker 1: कृष्ण भेज देगा"], "Krishna"), "Krishna");
  assert.equal(owner(["Speaker 1: सनी भेज देगा"], "Sunny"), "Sunny");
  assert.equal(owner(["Speaker 1: संपत और विक्की भेज देंगे"], "Sampat, Vicky"), "Sampat, Vicky");
  assert.equal(owner(["Speaker 1: अमन भेज देगा"], "Aman"), "Aman");
  assert.equal(owner(["Speaker 1: ईशा भेज देगी"], "Isha"), "Isha"); // one consonant: nothing to compare
  assert.equal(owner(["Speaker 1: Krishna will send it"], "कृष्ण"), "कृष्ण");
  assert.equal(owner(["Speaker 1: मीरा भेज देगी"], "Rohit"), null);
  for (const [a, b] of [["Krishna", "कृष्ण"], ["Sunny", "सनी"], ["Vicky", "विक्की"], ["Amrita", "अमृता"], ["Ramya", "रम्या"], ["Monica", "मोनिका"]]) assert.equal(skeleton(a), skeleton(b), a);
  // A deadline in Latin letters against Devanagari talk the check cannot read: kept.
  const r = check(["Ravi: पखवाड़े भर में भेज दूंगा"], { items: [{ text: "Send it", due_text: "in a fortnight", due_date: "2027-01-06" }] });
  assert.deepEqual(r.changes, []);
  const k = check(["Ravi: इसे जुम्मे तक भेज दूंगा"], { items: [{ text: "Send it", due_text: "Friday", due_date: "2026-12-25" }] });
  assert.deepEqual(k.changes, []);
});

test("figures the reader hears in words are not marked", () => {
  const flagged = (lines: string[], text: string) => check(lines, { decisions: [text] }).notes.decisions[0].text !== text;
  const hindi = ["Ravi: मार्जिन बाईस प्रतिशत है और एडवांस अड़तालीस हज़ार."];
  assert.equal(flagged(hindi, "The margin is 22%, the advance ₹48,000"), false);
  assert.equal(flagged(hindi, "The margin is 25%"), true);
  assert.equal(flagged(hindi, "The advance is ₹58,000"), true);
  assert.equal(flagged(["Ravi: the budget is one and a half lakh, maybe two point five crore later."], "The budget is ₹1.5 lakh, later ₹2.5 crore"), false);
  assert.equal(flagged(["Ravi: the budget is one and a half lakh."], "The budget is ₹2.5 lakh"), true);
  assert.equal(flagged(["Ravi: call me on 98765 43210."], "Call 9876543210"), false);
  assert.equal(flagged(["Ravi: call me on 98765 43210."], "Call 9876543211"), true);
  // A word the reader does not know straight before "percent" or "lakh" may be the figure: no mark for that kind.
  const odd = ["Ravi: margin paintaaliss percent hai, budget pauney dho lakh ka."];
  assert.equal(flagged(odd, "The margin is 45%"), false);
  assert.equal(flagged(odd, "The budget is ₹1.75 lakh"), false);
  assert.equal(flagged(odd, "The price is ₹500"), true);
  for (const [word, n] of [["इक्यावन", 51], ["निन्यानवे", 99], ["sattavan", 57], ["unhattar", 69]] as const) assert.equal(flagged([`Ravi: ${word} hazaar`], `It costs ₹${n},000`), false, word);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCleaned, rejectReason } from "./cleanup";
import { markUntraced, transcriptLines } from "./prompt";

const vocab = ["Kasif", "Polarein", "Vareeka"];
const why = (a: string, b: string, o: { unsure?: string[]; people?: string[] } = {}) => rejectReason(a, b, vocab, o);

test("punctuation, capitals, spacing, fillers, a doubled small word and an unsure listed name are allowed", () => {
  for (const [a, b, unsure] of [
    ["um so uh we we will send it to kasif on friday", "So we will send it to Kasif on Friday.", []],
    ["send it to cashif today", "Send it to Kasif today.", ["cashif"]],
    ["send the the file to polarin", "Send the file to Polarein.", ["polarin"]],
    ["we can not ship to day", "We cannot ship today.", []],
    ["we pay ₹40,000 at 9:30 a.m.", "We pay ₹40000 at 9:30 am.", []],
    ["we'll pay 1,00,000", "We'll pay 100000.", []],
    ["हम कल दो लाख भेजेंगे", "हम कल, दो लाख भेजेंगे।", []],
    ["client ko file bhej denge", "Client ko file bhej denge.", []],
    ["Yes.", "Yes.", []],
  ] as [string, string, string[]][]) assert.equal(why(a, b, { unsure }), null, b);
});

// Every example of the two reviews that an earlier guard let through.
test("changed facts are refused, in every language", () => {
  const names = ["Rohan", "Rohit", "Meera", "Ravi", "Priya", "Kasif", "Karan", "Arjun", "Sunita", "Zoravar"];
  for (const [a, b] of [
    ["पच्चीस हजार", "पैंतीस हजार"], ["प्रिया को बताना", "प्रकाश को बताना"], ["Meera 500 and Ravi 700", "Meera 700 and Ravi 500"],
    ["will not ship Monday but we will call", "will ship Monday but we will not call"], ["we cant send it", "we can send it"],
    ["it is unapproved", "it is approved"], ["meet at 9 am", "meet at 9 pm"], ["sawa teen baje", "sadhe teen baje"],
    ["ask Rohan today", "ask Rohit today"], ["pay 1.5 lakh", "pay 15 lakh"], ["minus -5 degrees", "minus 5 degrees"],
    ["room 5 10 people", "room 510 people"], ["no no we stop", "no we stop"], ["पांच पांच रुपये", "पांच रुपये"],
    ["the screw is 10 mm long", "the screw is 10 long"], ["we are now here", "we are nowhere"],
    ["send it to the client", "Send it to Kasif."], ["we are done", "हम हो गए"],
    // C4: a doubled word never disappears
    ["Stop stop the shipment", "the shipment"], ["Approve approve the payment", "The payment"], ["Send it to Ravi Ravi today", "Send it to today"],
    // C5: a Devanagari line keeps the engine's words
    ["नौ लाख", "no lakh"], ["सौ रुपये", "so rupaye"], ["मई में", "mai mein"], ["साठ लोग", "saath log"], ["हम हम आएंगे", "हम आएंगे"], ["हम कल आएंगे", "Hum kal aayenge"],
    // C7
    ["We'll send the money", "Well, send the money"], ["she'd go", "shed go"], ["kabhi kabhi we meet", "kabhi we meet"], ["कभी कभी", "कभी"],
    ["5-6 lakh", "5 6 lakh"], ["5,60", "560"], ["the ER ward", "the ward"], ["we had had it", "we had it"],
  ] as [string, string][]) assert.notEqual(rejectReason(a, b, names, { unsure: a.toLowerCase().split(" ") }), null, `${a} -> ${b}`);
});

test("C6: a name is replaced only when the engine was unsure of it and it is nobody's and no common name", () => {
  const list = ["Karan", "Arjun", "Sunita", "Zoravar"];
  const ask = (a: string, b: string, o: { unsure?: string[]; people?: string[] }) => rejectReason(a, b, list, o);
  assert.equal(ask("zorawar will pay", "Zoravar will pay", { unsure: ["zorawar"] }), null);
  assert.ok(ask("zorawar will pay", "Zoravar will pay", {}), "the engine was sure");
  assert.ok(ask("zorawar will pay", "Zoravar will pay", { unsure: ["zorawar"], people: ["Zorawar Singh"] }), "a colleague's name");
  for (const [a, b] of [["Kiran", "Karan"], ["Arjan", "Arjun"], ["Sunit", "Sunita"]]) assert.ok(ask(`${a} will pay`, `${b} will pay`, { unsure: [a.toLowerCase()] }), a);
});

test("the organisation's own name is put right even when the engine was sure; other words are not", () => {
  const own = ["Polarein", "Polarein Enterprises"];
  const ask = (a: string, b: string, o: { own?: string[]; people?: string[] } = { own }) => rejectReason(a, b, [...own, "Zoravar"], o);
  assert.equal(ask("note taker to polarine ka chaahie", "Note taker to Polarein ka chaahie."), null);
  assert.ok(ask("note taker to polarine ka chaahie", "Note taker to Polarein ka chaahie.", {}));
  assert.ok(ask("zorawar will pay", "Zoravar will pay"));
  assert.ok(ask("a polar region", "a Polarein region"));
  assert.ok(ask("polarine will pay", "Polarein will pay", { own, people: ["Polarine Das"] }));
});

test("random edits: nothing outside the allowed set gets through", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  // No word here may stand in for another: any change of a word, its order or its presence must be refused.
  const pools = [
    "we will send the signed design to our client before lunch and not after it Rohan Meera 500 700 pm friday cannot agree approved".split(" "),
    "hum client ko design bhej denge lekin payment nahi aaya Ravi kal subah teen baje pachis hazar".split(" "),
    "हम क्लाइंट को डिजाइन भेज देंगे लेकिन पैसा नहीं आया रवि कल सुबह तीन बजे पच्चीस हजार प्रिया प्रकाश".split(" "),
  ];
  let tried = 0;
  for (let round = 0; round < 6000; round++) {
    const pool = pools[round % 3];
    const line = Array.from({ length: 3 + rnd(8) }, () => pool[rnd(pool.length)]).filter((w, i, a) => w !== a[i - 1]);
    const out = [...line];
    const i = rnd(out.length);
    const kind = rnd(4);
    if (kind === 0) out[i] = pool[rnd(pool.length)];
    else if (kind === 1) out.splice(i, 0, pool[rnd(pool.length)]);
    else if (kind === 2) out.splice(i, 1);
    else if (i + 1 < out.length) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    if (out.join(" ") === line.join(" ")) continue;
    // Saying a word twice, or once less when it was doubled by the edit, is the one allowed change these can make.
    const once = (a: string[]) => a.filter((w, k) => w !== a[k - 1]).join(" ");
    if (once(out) === once(line) && out.length < line.length) continue;
    tried++;
    assert.notEqual(rejectReason(line.join(" "), out.join(" "), ["Kasif", "Polarein"], { unsure: line.map((w) => w.toLowerCase()) }), null, `${line.join(" ")} -> ${out.join(" ")}`);
  }
  assert.ok(tried > 4000, String(tried));
});

test("the tool's answer is read defensively", () => {
  assert.deepEqual([...parseCleaned({ lines: [{ ref: "[L1]", text: " hi " }, { ref: 2 }, null] })], [["L1", "hi"]]);
  assert.equal(parseCleaned("x").size, 0);
});

test("unclear lines are marked for the notes, and an item tied to no line says so", () => {
  assert.match(transcriptLines([{ id: "a", startMs: 0, speaker: "Aman", text: "hmm", unclear: true }]).text, /Aman \(unclear audio\): hmm/);
  const marked = markUntraced({ decisions: [{ text: "Ship", segment_ids: [] }, { text: "Hold", segment_ids: ["a"] }], actionItems: [{ text: "Call", segmentIds: [] }] });
  assert.deepEqual([marked.decisions[0].text, marked.decisions[1].text, marked.actionItems[0].text], ["Ship (unverified)", "Hold", "Call (unverified)"]);
});

/*
 * 7.9 AU-7 the agent that runs next to Tally (connectors/tally-agent/agent.mjs), against a fake Tally and a fake PBS on this
 * machine: it only ever asks Tally to export, takes party records only, keeps the token out of its output, and loses nothing
 * while PBS can't be reached.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const load = () => import("../../connectors/tally-agent/agent.mjs");

const ledger = (name: string, parent: string, bal: string, guid: string) => `<LEDGER NAME="${name}"><GUID TYPE="String">${guid}</GUID><PARENT TYPE="String">${parent}</PARENT><CLOSINGBALANCE TYPE="Amount">${bal}</CLOSINGBALANCE></LEDGER>`;
const env = (inner: string) => `<ENVELOPE><BODY><DATA><COLLECTION>${inner}</COLLECTION></DATA></BODY></ENVELOPE>`;
const group = (name: string, parent: string) => `<GROUP NAME="${name}"><PARENT TYPE="String">${parent}</PARENT></GROUP>`;
const GROUPS = env(group("Sundry Debtors", "Current Assets") + group("Sundry Creditors", "Current Liabilities") + group("North", "Sundry Debtors") + group("Salary Payable", "Sundry Creditors") + group("Indirect Expenses", ""));
const LEDGERS: Record<string, string> = {
  "Sundry Debtors": env(ledger("ZZ Buyer &amp; Co", "Sundry Debtors", "-1180.00", "g1") + ledger("ZZ Wages advance", "Sundry Debtors", "-10.00", "g9")),
  "Sundry Creditors": env(ledger("ZZ Seller", "Sundry Creditors", "500.00", "g2")),
  North: env(ledger("ZZ North Buyer", "North", "-5.00", "g3")),
};
const COMPANY = env(`<COMPANY NAME="ZZ Traders"><NAME>ZZ Traders</NAME></COMPANY>`);
const ANSWERS: Record<string, string> = {
  PBSCompany: COMPANY,
  PBSGroups: GROUPS,
  PBSBills: env(`<BILL NAME="INV-1"><PARENT>ZZ Buyer &amp; Co</PARENT><BILLDATE>20260401</BILLDATE><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD><CLOSINGBALANCE>-1180.00</CLOSINGBALANCE></BILL><BILL NAME="SAL"><PARENT>ZZ Staff</PARENT><CLOSINGBALANCE>9.00</CLOSINGBALANCE></BILL>`),
  PBSReceipts: env(`<VOUCHER><GUID>v1</GUID><DATE>20260402</DATE><VOUCHERNUMBER>R-1</VOUCHERNUMBER><PARTYLEDGERNAME>ZZ Buyer &amp; Co</PARTYLEDGERNAME><AMOUNT>500.00</AMOUNT></VOUCHER><VOUCHER><GUID>v2</GUID><DATE>20260402</DATE><PARTYLEDGERNAME>ZZ Staff</PARTYLEDGERNAME><AMOUNT>7.00</AMOUNT></VOUCHER>`),
};

async function serve(handle: (req: http.IncomingMessage, body: string) => { status?: number; body: string | Buffer }) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const a = handle(req, body);
      res.writeHead(a.status ?? 200);
      res.end(a.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

test("nothing is sent until the groups are ticked and the names have been seen; then ticked groups only, exports only", async () => {
  const { run, setup } = await load();
  const asked: string[] = [];
  const posted: { company: string; kind: string; records: Record<string, unknown>[]; open?: string[]; parties?: string[] }[] = [];
  const tally = await serve((_, body) => {
    asked.push(body);
    const id = /<ID>(\w+)<\/ID>/.exec(body)![1]!;
    const of = /<CHILDOF>([^<]*)<\/CHILDOF>/.exec(body)?.[1];
    const xml = id === "PBSLedgers" ? LEDGERS[of!.replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))] ?? env("") : ANSWERS[id]!;
    return { body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]) };
  });
  let down = false;
  let groups = ["Sundry Debtors", "Sundry Creditors", "North"];
  const token = "t".repeat(43);
  const pbs = await serve((req, body) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.url, "/api/connectors/tally/ingest");
    if (down) return { status: 503, body: "" };
    if (req.method === "GET") return { body: JSON.stringify({ ok: true, company: "ZZ Traders", kinds: ["ledgers", "bills", "receipts"], everyMinutes: 60, agentVersion: 1, groups }) };
    posted.push(JSON.parse(body));
    return { body: JSON.stringify({ ok: true, written: 1, unchanged: 0, skipped: 0, settled: 0, failed: 0 }) };
  });
  const config = { server: pbs.url, token, tally: tally.url, stateFile: path.join(mkdtempSync(path.join(tmpdir(), "zz-tally-")), "state.json") };
  const said: string[] = [];
  const log = (s: string) => void said.push(s);
  const answers = (...a: string[]) => async () => a.shift() ?? "";
  try {
    // Never set up: Tally isn't even read.
    assert.equal((await run(config, log)).ok, false);
    assert.equal(asked.length, 0);
    assert.ok(said.join("\n").includes("setup"));
    // Setup that is not confirmed allows nothing.
    assert.equal(await setup(config, log, answers("", "no")), false);
    assert.equal((await run(config, log)).ok, false);
    assert.equal(posted.length, 0);
    // The preview: every group listed, only the two usual ones ticked, salary groups can't be, names and no amounts.
    said.length = 0;
    assert.equal(await setup(config, log, answers("", "SEND")), true);
    const shown = said.join("\n");
    assert.match(shown, /\[x\] Sundry Debtors/);
    assert.match(shown, /\[x\] Sundry Creditors/);
    assert.match(shown, /\[ \] North/);
    assert.ok(!/\d\. \[.\] Salary Payable/.test(shown));
    assert.ok(shown.includes("ZZ Buyer & Co") && shown.includes("ZZ Seller"));
    assert.ok(!shown.includes("ZZ North Buyer") && !shown.includes("1180"));
    assert.match(shown, /Left out because they read like salaries or staff: ZZ Wages advance\./);
    assert.equal(posted.length, 0, "a preview sends nothing");

    down = true;
    assert.equal((await run(config, log, new Date("2026-04-10T00:00:00Z"))).ok, false);
    down = false;
    asked.length = 0;
    assert.equal((await run(config, log, new Date("2026-05-20T00:00:00Z"))).ok, true);
    for (const x of asked) {
      assert.match(x, /<TALLYREQUEST>Export<\/TALLYREQUEST>/);
      assert.ok(!/<TALLYREQUEST>(Import|Execute)|<TYPE>(Function|Data)<|ACTION/i.test(x), x);
      assert.match(x, /<SVCURRENTCOMPANY>ZZ Traders<\/SVCURRENTCOMPANY>/);
      assert.ok(!x.includes("<CHILDOF>North"), "a group nobody ticked here is not read, whatever the server asks");
    }
    const of = (kind: string) => posted.filter((p) => p.kind === kind);
    assert.deepEqual(of("ledgers")[0]!.records, [
      { id: "g1", name: "ZZ Buyer & Co", group: "Sundry Debtors", balance: 1180 },
      { id: "g2", name: "ZZ Seller", group: "Sundry Creditors", balance: -500 },
    ]);
    assert.deepEqual(of("bills")[0]!.records, [{ id: "g1|INV-1", party: "ZZ Buyer & Co", ref: "INV-1", date: "2026-04-01", dueDate: "2026-05-01", amount: 1180 }]);
    // What is still open, and whose bills that answer covers: only those may be settled.
    assert.deepEqual([of("bills").at(-1)!.open, of("bills").at(-1)!.parties], [["g1|INV-1"], ["g1", "g2"]]);
    assert.ok(posted.every((p) => p.company === "ZZ Traders"));
    assert.deepEqual(of("receipts")[0]!.records, [{ id: "v1", party: "ZZ Buyer & Co", number: "R-1", date: "2026-04-02", amount: 500 }]);
    assert.ok(!/ZZ Staff|Wages/.test(JSON.stringify(posted)));
    // A receipt entered today may carry an old date: every run reads 90 days back.
    asked.length = 0;
    await run(config, log, new Date("2026-05-25T00:00:00Z"));
    assert.match(asked.find((x) => x.includes("PBSReceipts"))!, /<SVFROMDATE TYPE="Date">20260224</);
    // Ticked here and allowed there: both are needed.
    groups = ["Sundry Creditors"];
    posted.length = 0;
    await run(config, log, new Date("2026-05-26T00:00:00Z"));
    assert.deepEqual(posted.filter((p) => p.kind === "ledgers").flatMap((p) => p.records.map((r) => r.name)), ["ZZ Seller"]);
    assert.ok(!(said.join("\n") + readFileSync(config.stateFile, "utf8")).includes(token));
  } finally {
    await tally.close();
    await pbs.close();
  }
});

test("the agent refuses to send its token over plain http to another machine, and needs no package", async () => {
  const { run } = await load();
  await assert.rejects(run({ server: "http://pbs.example.com", token: "x", tally: "http://127.0.0.1:9" }, () => {}), /https/);
  const source = readFileSync("connectors/tally-agent/agent.mjs", "utf8");
  for (const m of source.matchAll(/from\s+["']([^"']+)["']/g)) assert.match(m[1]!, /^node:/);
});

test("an amount is read or left out, never taken as 0", async () => {
  const { parseAmount } = await load();
  // Tally writes a debit as negative; sent: positive means they owe you.
  for (const [text, sent] of [["-1180.00", 1180], ["500.00", -500], ["-1,18,000.50", 118000.5], ["1180.00 Dr", 1180], ["1180.00 Cr", -1180], ["-$ 1000.00 @ ₹ 83/$ = -₹ 83000.00", 83000], ["₹ -250", 250], ["Rs. 40.00 Cr", -40], ["0.00", 0]] as const)
    assert.equal(parseAmount(text), sent, text);
  for (const text of [undefined, "", "  ", "abc", "1.180,00", "12 34", "-$ 1000.00 @ ₹ 83/$", "1180.00 Dr Cr", "1e9"]) assert.equal(parseAmount(text), null, String(text));
});

test("staff words are whole words", async () => {
  const { STAFF } = await load();
  for (const name of ["Salary Payable", "Salaries", "Wages", "Staff Loans", "Employee Advances", "Imprest - Ravi", "Ravi Kumar (Director Drawings)", "Bonus payable", "EPF Payable", "ESIC", "ESI Payable", "Pay-slip", "PF Payable", "P.F. Payable", "E.S.I. Payable", "Labour Charges", "Labor Charges", "Salaries_Payable", "Staff_Loans"]) assert.ok(STAFF.test(name), name);
  // Customers whose names read like pay are refused too: sending too little is preferred. The setup and each run name them.
  for (const name of ["Bonus Sports", "Drawing Instruments", "Imprest Engineering", "Provident Housing"]) assert.ok(STAFF.test(name), name);
  for (const name of ["Swagelok India", "Salarpuria Sattva", "Chennai Sewage Board", "ESI Hospital Supplies", "Staffordshire Pottery", "Bonusan Foods"]) assert.ok(!STAFF.test(name), name);
  assert.equal(String(STAFF), String((await import("../lib/automations/connector-fields")).STAFF), "the same rule on both sides");
});

/** A Tally with these ledgers and bills under Sundry Debtors, and a PBS that answers as told. */
async function world(o: { ledgers: string; bills?: string; receipts?: string; company?: string; answer?: (kind: string) => number; held?: () => number; find?: (asked: string[]) => string }) {
  const posted: { company: string; kind: string; records: Record<string, unknown>[]; open?: string[]; parties?: string[]; unreadable?: number; cancelled?: string[]; removed?: number }[] = [];
  const tally = await serve((_, body) => {
    const id = /<ID>(\w+)<\/ID>/.exec(body)![1]!;
    const bodies: Record<string, string> = {
      PBSGroups: env(group("Sundry Debtors", "Current Assets")), PBSLedgers: env(o.ledgers), PBSBills: o.bills ?? env(""), PBSReceipts: env(o.receipts ?? ""),
      PBSCompany: env(o.company === "" ? "" : `<COMPANY NAME="${o.company ?? "ZZ Traders"}"></COMPANY>`),
    };
    // Vouchers asked for by id: by default, those of the receipts that are among them.
    if (id === "PBSFindReceipts") {
      const asked = [...body.matchAll(/\$GUID = "([^"]+)"/g)].map((m) => m[1]!);
      const there = (o.receipts ?? "").match(/<VOUCHER>.*?<\/VOUCHER>/g) ?? [];
      return { body: o.find?.(asked) ?? env(there.filter((v) => asked.some((a) => v.includes(`<GUID>${a}</GUID>`))).join("")) };
    }
    return { body: bodies[id]! };
  });
  const pbs = await serve((req, body) => {
    if (req.method === "GET") return { body: JSON.stringify({ ok: true, company: "ZZ Traders", kinds: ["ledgers", "bills", "receipts"], everyMinutes: 60, agentVersion: 1, groups: ["Sundry Debtors"] }) };
    const got = JSON.parse(body);
    posted.push(got);
    const status = o.answer?.(got.kind) ?? 200;
    return { status, body: JSON.stringify(status === 200 ? { ok: true, held: got.cancelled ? (o.held?.() ?? 0) : 0 } : { error: "Refused." }) };
  });
  const dir = mkdtempSync(path.join(tmpdir(), "zz-tally-"));
  const config = { server: pbs.url, token: "t".repeat(43), tally: tally.url, stateFile: path.join(dir, "state.json") };
  writeFileSync(config.stateFile, JSON.stringify({ approval: { company: "ZZ Traders", groups: ["Sundry Debtors"] } }));
  const said: string[] = [];
  return { config, dir, posted, said, log: (s: string) => void said.push(s), close: async () => (await tally.close(), await pbs.close()) };
}
const bill = (party: string, ref: string, amount: string) => `<BILL NAME="${ref}"><PARENT>${party}</PARENT><CLOSINGBALANCE>${amount}</CLOSINGBALANCE></BILL>`;

test("a bill whose amount can't be read stays open and keeps its old amount; the log counts them without names", async () => {
  const { run } = await load();
  const w = await world({
    ledgers: ledger("ZZ Buyer", "Sundry Debtors", "gibberish", "g1") + ledger("ZZ Wages Buyer", "Sundry Debtors", "-1.00", "g2") + ledger("ZZ No Guid", "Sundry Debtors", "-1.00", ""),
    bills: env(bill("ZZ Buyer", "INV-1", "1180.00 ??") + bill("ZZ Buyer", "INV-2", "-20.00")),
  });
  try {
    await run(w.config, w.log);
    const bills = w.posted.filter((p) => p.kind === "bills");
    assert.deepEqual(bills[0]!.records.map((r) => r.ref), ["INV-2"]);
    assert.deepEqual([bills.at(-1)!.open, bills.at(-1)!.parties], [["g1|INV-1", "g1|INV-2"], ["g1"]]);
    assert.deepEqual(w.posted.filter((p) => p.kind === "ledgers").flatMap((p) => p.records), []);
    assert.equal(w.posted.reduce((n, p) => n + (p.unreadable ?? 0), 0), 2);
    const said = w.said.join("\n");
    assert.match(said, /1 amounts? could not be read/);
    assert.match(said, /Left out.*ZZ Wages Buyer/, "the admin sees who the word filter refused, on this computer");
    assert.ok(!JSON.stringify(w.posted).includes("Wages"));
  } finally {
    await w.close();
  }
});

test("nothing is called paid on an answer that is cut short; one refused kind doesn't stop the others; the company comes from Tally", async () => {
  const { run } = await load();
  const cut = await world({ ledgers: ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1"), bills: `<ENVELOPE><BODY><DATA><COLLECTION>${bill("ZZ Buyer", "INV-1", "-1.00")}<BILL NAME="INV-2"><PAR` });
  try {
    assert.equal((await run(cut.config, cut.log)).ok, false);
    assert.deepEqual(cut.posted.filter((p) => p.open), []);
  } finally {
    await cut.close();
  }
  const refused = await world({ ledgers: ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1"), bills: env(bill("ZZ Buyer", "INV-1", "-1.00")), answer: (kind) => (kind === "ledgers" ? 409 : 200) });
  try {
    assert.equal((await run(refused.config, refused.log)).ok, false);
    assert.ok(refused.posted.some((p) => p.kind === "bills" && p.open));
  } finally {
    await refused.close();
  }
  for (const company of ["ZZ Other", ""]) {
    const other = await world({ ledgers: ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1"), company });
    try {
      await run(other.config, other.log);
      assert.ok(other.posted.every((p) => p.company !== "ZZ Traders"));
      if (!company) assert.equal(other.posted.length, 0);
    } finally {
      await other.close();
    }
  }
});

test("a config saved with a byte order mark is read", async () => {
  const { readConfig } = await load();
  const file = path.join(mkdtempSync(path.join(tmpdir(), "zz-tally-")), "config.json");
  writeFileSync(file, "\uFEFF" + JSON.stringify({ server: "https://pbs.example.com", token: "x" }));
  assert.equal((await readConfig(file)).token, "x");
});

test("a cancelled receipt is reported by its id; a ledger that is gone is counted once", async () => {
  const { run } = await load();
  const receipt = (guid: string, cancelled: string, party: string, amount: string) =>
    `<VOUCHER><GUID>${guid}</GUID><DATE>20260510</DATE><PARTYLEDGERNAME>${party}</PARTYLEDGERNAME><AMOUNT>${amount}</AMOUNT><ISCANCELLED>${cancelled}</ISCANCELLED></VOUCHER>`;
  const o = {
    ledgers: ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1") + ledger("ZZ Gone", "Sundry Debtors", "-1.00", "g2"),
    receipts: receipt("v1", "No", "ZZ Buyer", "100.00") + receipt("v2", "Yes", "", ""),
  };
  const w = await world(o);
  try {
    await run(w.config, w.log);
    const receipts = w.posted.filter((p) => p.kind === "receipts");
    assert.deepEqual(receipts.flatMap((p) => p.records.map((r) => r.id)), ["v1"]);
    assert.deepEqual(receipts.flatMap((p) => p.cancelled ?? []), ["v2"]);
    assert.ok(w.posted.every((p) => !p.removed));
    o.ledgers = ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1");
    w.posted.length = 0;
    await run(w.config, w.log);
    assert.equal(w.posted.reduce((n, p) => n + (p.removed ?? 0), 0), 1);
    assert.match(w.said.join("\n"), /1 ledgers? .*no longer/);
    w.posted.length = 0;
    await run(w.config, w.log);
    assert.equal(w.posted.reduce((n, p) => n + (p.removed ?? 0), 0), 0);
  } finally {
    await w.close();
  }
});

test("a deleted receipt is reported like a cancelled one, only on a complete answer, again while it is held", async () => {
  const { run } = await load();
  const receipt = (guid: string, date: string, party = "ZZ Buyer") => `<VOUCHER><GUID>${guid}</GUID><DATE>${date}</DATE><PARTYLEDGERNAME>${party}</PARTYLEDGERNAME><AMOUNT>100.00</AMOUNT></VOUCHER>`;
  let held = 0;
  const all = receipt("v1", "20260510") + receipt("v2", "20260511") + receipt("v3", "20260301");
  const o = { ledgers: ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1"), receipts: all, held: () => held };
  const w = await world(o);
  const at = async (receipts: string, day = "2026-05-20") => {
    o.receipts = receipts;
    w.posted.length = 0;
    await run(w.config, w.log, new Date(`${day}T00:00:00Z`));
    return w.posted.filter((p) => p.kind === "receipts").flatMap((p) => p.cancelled ?? []);
  };
  try {
    assert.deepEqual(await at(all), []);
    // Cut short, or a voucher that can't be told apart: nothing is taken as deleted, and nothing is forgotten.
    assert.deepEqual(await at(receipt("v1", "20260510") + "<VOUCHER><GUID>v2"), []);
    assert.deepEqual(await at(receipt("v1", "20260510") + receipt("", "20260511")), []);
    // A party that is no longer ticked: its voucher is still there, so it isn't deleted.
    assert.deepEqual(await at(receipt("v1", "20260510") + receipt("v2", "20260511", "ZZ Elsewhere") + receipt("v3", "20260301")), []);
    // v2 is gone; v3 is older than the 90 days now read.
    held = 1;
    assert.deepEqual(await at(receipt("v1", "20260510"), "2026-06-15"), ["v2"]);
    held = 0;
    assert.deepEqual(await at(receipt("v1", "20260510"), "2026-06-15"), ["v2"]);
    assert.deepEqual(await at(receipt("v1", "20260510"), "2026-06-15"), []);
  } finally {
    await w.close();
  }
});

test("a receipt moved to an older date is found by its id and left; when Tally can't say, the amount stays", async () => {
  const { run } = await load();
  const receipt = (guid: string, date: string) => `<VOUCHER><GUID>${guid}</GUID><DATE>${date}</DATE><PARTYLEDGERNAME>ZZ Buyer</PARTYLEDGERNAME><AMOUNT>100.00</AMOUNT></VOUCHER>`;
  const asked: string[][] = [];
  let reply: string | undefined;
  const o = { ledgers: ledger("ZZ Buyer", "Sundry Debtors", "-1.00", "g1"), receipts: receipt("v1", "20260510") + receipt("v2", "20260511"), find: (ids: string[]) => (asked.push(ids), reply!) };
  const w = await world(o);
  const at = async () => {
    w.posted.length = 0;
    w.said.length = 0;
    await run(w.config, w.log, new Date("2026-05-20T00:00:00Z"));
    return w.posted.filter((p) => p.kind === "receipts").flatMap((p) => p.cancelled ?? []);
  };
  try {
    assert.deepEqual(await at(), []);
    assert.equal(asked.length, 0, "nothing is missing, nothing is asked");
    o.receipts = receipt("v1", "20260510");
    // Cut short, an error, or an answer without the one that is certainly there: Tally can't say.
    for (const bad of ["<ENVELOPE><BODY>", env("<LINEERROR>no</LINEERROR>"), env("")]) {
      reply = bad;
      assert.deepEqual(await at(), []);
      assert.match(w.said.join("\n"), /1 receipts? .*could not be checked/);
    }
    assert.deepEqual(asked.at(-1)!.sort(), ["v1", "v2"]);
    // Still there, under an older date.
    reply = env(receipt("v1", "20260510") + receipt("v2", "20250101"));
    assert.deepEqual(await at(), []);
    const before = asked.length;
    assert.deepEqual(await at(), []);
    assert.equal(asked.length, before, "not asked again");
    // Gone for good.
    o.receipts = receipt("v1", "20260510") + receipt("v3", "20260512");
    reply = undefined;
    await at();
    o.receipts = receipt("v1", "20260510");
    assert.deepEqual(await at(), ["v3"]);
  } finally {
    await w.close();
  }
});

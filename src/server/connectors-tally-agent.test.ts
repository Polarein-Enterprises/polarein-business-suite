/*
 * 7.9 AU-7 the agent that runs next to Tally (connectors/tally-agent/agent.mjs), against a fake Tally and a fake PBS on this
 * machine: it only ever asks Tally to export, takes party records only, keeps the token out of its output, and loses nothing
 * while PBS can't be reached.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const load = () => import("../../connectors/tally-agent/agent.mjs");

const ledger = (name: string, parent: string, bal: string, guid: string) => `<LEDGER NAME="${name}"><GUID TYPE="String">${guid}</GUID><PARENT TYPE="String">${parent}</PARENT><CLOSINGBALANCE TYPE="Amount">${bal}</CLOSINGBALANCE></LEDGER>`;
const env = (inner: string) => `<ENVELOPE><BODY><DATA><COLLECTION>${inner}</COLLECTION></DATA></BODY></ENVELOPE>`;
const ANSWERS: Record<string, string> = {
  PBSDebtors: env(ledger("ZZ Buyer &amp; Co", "Sundry Debtors", "-1180.00", "g1")),
  PBSCreditors: env(ledger("ZZ Seller", "Sundry Creditors", "500.00", "g2")),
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

test("one run: exports only, party records only, in UTF-16 too, and the token never printed", async () => {
  const { run } = await load();
  const asked: string[] = [];
  const posted: { kind: string; records: Record<string, unknown>[]; open?: string[] }[] = [];
  const tally = await serve((_, body) => {
    asked.push(body);
    const id = /<ID>(\w+)<\/ID>/.exec(body)![1]!;
    return { body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ANSWERS[id]!, "utf16le")]) };
  });
  let down = true;
  const token = "t".repeat(43);
  const pbs = await serve((req, body) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.url, "/api/connectors/tally/ingest");
    if (down) return { status: 503, body: "" };
    if (req.method === "GET") return { body: JSON.stringify({ ok: true, company: "ZZ Traders", kinds: ["ledgers", "bills", "receipts"], everyMinutes: 60, agentVersion: 1 }) };
    posted.push(JSON.parse(body));
    return { body: JSON.stringify({ ok: true, written: 1, unchanged: 0, skipped: 0, settled: 0, failed: 0 }) };
  });
  const config = { server: pbs.url, token, tally: tally.url, stateFile: path.join(mkdtempSync(path.join(tmpdir(), "zz-tally-")), "state.json") };
  const said: string[] = [];
  const log = (s: string) => void said.push(s);
  try {
    assert.equal((await run(config, log, new Date("2026-04-10T00:00:00Z"))).ok, false);
    assert.equal(asked.length, 0);
    down = false;
    assert.equal((await run(config, log, new Date("2026-05-20T00:00:00Z"))).ok, true);
    for (const x of asked) {
      assert.match(x, /<TALLYREQUEST>Export<\/TALLYREQUEST>/);
      assert.ok(!/<TALLYREQUEST>(Import|Execute)|<TYPE>(Function|Data)<|ACTION/i.test(x), x);
      assert.match(x, /<SVCURRENTCOMPANY>ZZ Traders<\/SVCURRENTCOMPANY>/);
    }
    const of = (kind: string) => posted.filter((p) => p.kind === kind);
    assert.deepEqual(of("ledgers")[0]!.records, [
      { id: "g1", name: "ZZ Buyer & Co", group: "Sundry Debtors", primaryGroup: "Sundry Debtors", balance: 1180 },
      { id: "g2", name: "ZZ Seller", group: "Sundry Creditors", primaryGroup: "Sundry Creditors", balance: -500 },
    ]);
    assert.deepEqual(of("bills")[0]!.records, [{ id: "ZZ Buyer & Co|INV-1", party: "ZZ Buyer & Co", ref: "INV-1", date: "2026-04-01", dueDate: "2026-05-01", amount: 1180 }]);
    assert.deepEqual(of("bills").at(-1)!.open, ["ZZ Buyer & Co|INV-1"]);
    assert.deepEqual(of("receipts")[0]!.records, [{ id: "v1", party: "ZZ Buyer & Co", number: "R-1", date: "2026-04-02", amount: 500 }]);
    assert.ok(!JSON.stringify(posted).includes("ZZ Staff"));
    // The next run asks for receipts from a week before the last one that got through.
    asked.length = 0;
    await run(config, log, new Date("2026-05-25T00:00:00Z"));
    assert.match(asked.find((x) => x.includes("PBSReceipts"))!, /<SVFROMDATE TYPE="Date">20260513</);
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

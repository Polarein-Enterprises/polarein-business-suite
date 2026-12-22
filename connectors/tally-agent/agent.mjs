#!/usr/bin/env node
/*
 * Polarein Tally agent (7.9 AU-7). Runs on the computer that runs TallyPrime, reads from its XML port and sends to Polarein
 * with a connection token. Node 18 or newer; no other package.
 *
 *   node agent.mjs                 reads config.json beside this file and syncs on the schedule set in Polarein
 *   node agent.mjs my.json --once  one sync, then exits (for Windows Task Scheduler)
 *
 * config.json: { "server": "https://your.polarein.address", "token": "...", "tally": "http://127.0.0.1:9000" }
 * The token may be given in PBS_TALLY_TOKEN instead.
 *
 * It only ever sends Tally "Export" requests: nothing is written into Tally. It takes ledgers, outstanding bills and receipts
 * of Sundry Debtors and Sundry Creditors only, so salaries, expenses and bank ledgers never leave the computer.
 * While Polarein can't be reached nothing is queued on disk: the next sync reads Tally again, and receipts are read from a
 * week before the last sync that got through.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = 1;
const CHUNK = 200;
const DAY = 86_400_000;
const INGEST = "/api/connectors/tally/ingest";

const escapeXml = (s) => String(s).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
const decodeXml = (s) =>
  s.replace(/&#(\d+);|&(amp|lt|gt|quot|apos);/g, (_, n, name) => (n ? (Number(n) < 32 || Number(n) > 0x10ffff ? "" : String.fromCodePoint(Number(n))) : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name])).trim();

/** One export of a collection. The only kind of request this file can make. */
function exportRequest(id, company, collection, { from, to, formulas = "" } = {}) {
  const period = from ? `<SVFROMDATE TYPE="Date">${from}</SVFROMDATE><SVTODATE TYPE="Date">${to}</SVTODATE>` : "";
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>${period}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="${id}" ISMODIFY="No">${collection}</COLLECTION>${formulas}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

/** The <TAG ...>...</TAG> objects of an answer: their NAME attribute and their simple fields. */
function objects(xml, tag) {
  const out = [];
  for (const [, attrs, inner] of xml.matchAll(new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))) {
    const o = {};
    for (const [, key, value] of inner.matchAll(/<([A-Z]+)(?:\s[^>]*)?>([^<]*)<\/\1>/g)) o[key] ??= decodeXml(value);
    const name = /\sNAME="([^"]*)"/.exec(attrs ?? "");
    if (name) o.NAME = decodeXml(name[1]);
    out.push(o);
  }
  return out;
}

async function askTally(url, body) {
  const res = await fetch(url, { method: "POST", body, headers: { "content-type": "text/xml" }, redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Tally answered ${res.status}.`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const wide = (bytes[0] === 0xff && bytes[1] === 0xfe) || bytes[1] === 0;
  const text = bytes.toString(wide ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
  if (!text.includes("<ENVELOPE") || /<LINEERROR>/.test(text)) throw new Error("Tally could not answer. Is the company open, with the XML port on?");
  return text;
}

/** Tally writes a debit as a negative number. Sent: positive means they owe you, negative means you owe them. */
const owed = (s) => {
  const n = Number(String(s ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? 0 - n : 0;
};
const isoDate = (s) => (/^\d{8}$/.test(s ?? "") ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : undefined);
const tallyDate = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
function dueDate(billDate, credit) {
  const days = /^(\d{1,4})\s*Days?$/i.exec(credit ?? "");
  if (!days || !billDate) return isoDate(credit);
  return new Date(Date.parse(billDate) + Number(days[1]) * DAY).toISOString().slice(0, 10);
}

async function read(tally, company, kinds, since, now) {
  const parties = new Map(); // ledger name -> its primary group
  const ledgers = [];
  for (const [id, group, primaryGroup] of [["PBSDebtors", "$$GroupSundryDebtors", "Sundry Debtors"], ["PBSCreditors", "$$GroupSundryCreditors", "Sundry Creditors"]]) {
    const xml = await askTally(tally, exportRequest(id, company, `<TYPE>Ledger</TYPE><CHILDOF>${group}</CHILDOF><BELONGSTO>Yes</BELONGSTO><FETCH>GUID, Name, Parent, ClosingBalance</FETCH>`));
    for (const l of objects(xml, "LEDGER")) {
      if (!l.NAME) continue;
      parties.set(l.NAME, primaryGroup);
      ledgers.push({ id: l.GUID || l.NAME, name: l.NAME, group: l.PARENT || primaryGroup, primaryGroup, balance: owed(l.CLOSINGBALANCE) });
    }
  }
  const out = { ledgers };
  if (kinds.includes("bills")) {
    const xml = await askTally(tally, exportRequest("PBSBills", company, "<TYPE>Bills</TYPE><FETCH>Name, Parent, BillDate, BillCreditPeriod, ClosingBalance</FETCH>"));
    out.bills = objects(xml, "BILL")
      .filter((b) => b.NAME && parties.has(b.PARENT))
      .map((b) => {
        const date = isoDate(b.BILLDATE);
        return { id: `${b.PARENT}|${b.NAME}`, party: b.PARENT, ref: b.NAME, date, dueDate: dueDate(date, b.BILLCREDITPERIOD), amount: owed(b.CLOSINGBALANCE) };
      });
  }
  if (kinds.includes("receipts")) {
    const xml = await askTally(
      tally,
      exportRequest("PBSReceipts", company, "<TYPE>Voucher</TYPE><FETCH>GUID, Date, VoucherNumber, PartyLedgerName, Amount</FETCH><FILTER>PBSIsReceipt</FILTER>", {
        from: tallyDate(since), to: tallyDate(now), formulas: `<SYSTEM TYPE="Formulae" NAME="PBSIsReceipt">$$IsReceipt:$VoucherTypeName</SYSTEM>`,
      }),
    );
    out.receipts = objects(xml, "VOUCHER")
      .filter((v) => v.GUID && parties.has(v.PARTYLEDGERNAME) && isoDate(v.DATE))
      .map((v) => ({ id: v.GUID, party: v.PARTYLEDGERNAME, number: v.VOUCHERNUMBER || undefined, date: isoDate(v.DATE), amount: Math.abs(owed(v.AMOUNT)) }));
  }
  return out;
}

async function askServer(config, body) {
  const res = await fetch(new URL(INGEST, config.server), {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${config.token}`, "user-agent": `Polarein-Tally-Agent/${VERSION}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
    redirect: "error", // the token goes to the address in the config and nowhere else
    signal: AbortSignal.timeout(120_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Polarein answered ${res.status}. ${typeof json.error === "string" ? json.error : ""}`.trim());
  return json;
}

/** One sync. Returns { ok, everyMinutes }. Throws only for a config that must not be used. */
export async function run(config, log = console.log, now = new Date()) {
  const server = new URL(config.server);
  if (server.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(server.hostname)) throw new Error("The server address must start with https://.");
  let everyMinutes = 15;
  try {
    const settings = await askServer(config);
    everyMinutes = Number(settings.everyMinutes) || 60;
    if (settings.agentVersion > VERSION) log("A newer version of this agent is available. Download it from Polarein.");
    let state = {};
    if (config.stateFile) state = await readFile(config.stateFile, "utf8").then(JSON.parse).catch(() => ({}));
    const last = Date.parse(state.lastSync);
    const since = new Date(Number.isNaN(last) ? now.getTime() - 90 * DAY : Math.min(last, now.getTime()) - 7 * DAY);
    const data = await read(config.tally ?? "http://127.0.0.1:9000", settings.company, settings.kinds, since, now);
    let failed = 0;
    for (const kind of settings.kinds) {
      const records = data[kind] ?? [];
      const total = { written: 0, unchanged: 0, skipped: 0, failed: 0, settled: 0 };
      const post = async (body) => {
        const got = await askServer(config, { company: settings.company, kind, ...body });
        for (const k of Object.keys(total)) total[k] += got[k] ?? 0;
      };
      for (let i = 0; i < records.length; i += CHUNK) await post({ records: records.slice(i, i + CHUNK) });
      // Every bill still open, so that the ones paid since the last sync go to 0.
      if (kind === "bills" && records.length) await post({ records: [], open: records.map((b) => b.id) });
      failed += total.failed;
      log(`${kind}: ${records.length} read, ${total.written} written, ${total.unchanged} unchanged, ${total.skipped} skipped, ${total.settled} settled, ${total.failed} failed.`);
    }
    if (config.stateFile && !failed) await writeFile(config.stateFile, JSON.stringify({ lastSync: now.toISOString() }));
    return { ok: !failed, everyMinutes };
  } catch (e) {
    const why = e?.cause?.code ? `${e.message} (${e.cause.code})` : String(e?.message ?? e);
    log(`Sync failed: ${why.split(config.token).join("***")}`);
    return { ok: false, everyMinutes };
  }
}

async function main(args) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const once = args.includes("--once");
  const file = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(here, "config.json"));
  const config = JSON.parse(await readFile(file, "utf8"));
  config.token = process.env.PBS_TALLY_TOKEN || config.token;
  config.stateFile ??= path.join(path.dirname(file), "state.json");
  if (!config.server || !config.token) throw new Error("config.json needs server and token.");
  for (;;) {
    const result = await run(config, (s) => console.log(`${new Date().toISOString()} ${s}`));
    if (once) return void (process.exitCode = result.ok ? 0 : 1);
    await new Promise((r) => setTimeout(r, (result.ok ? result.everyMinutes : Math.min(result.everyMinutes, 15)) * 60_000));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}

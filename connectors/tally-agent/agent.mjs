#!/usr/bin/env node
/*
 * Polarein Tally agent (7.9 AU-7). Runs on the computer that runs TallyPrime, reads from its XML port and sends to Polarein
 * with a connection token. Node 18 or newer; no other package.
 *
 *   node agent.mjs setup           once, at this computer: tick the ledger groups and see the names (nothing is sent)
 *   node agent.mjs                 reads config.json beside this file and syncs on the schedule set in Polarein
 *   node agent.mjs my.json --once  one sync, then exits (for Windows Task Scheduler)
 *
 * config.json: { "server": "https://your.polarein.address", "token": "...", "tally": "http://127.0.0.1:9000" }
 * The token may be given in PBS_TALLY_TOKEN instead.
 *
 * It only ever sends Tally "Export" requests: nothing is written into Tally. Nothing is sent until someone at this computer has
 * run setup: it takes the ledgers, outstanding bills and receipts of the ledger groups ticked there (and listed in Polarein)
 * only, by default Sundry Debtors and Sundry Creditors, and never anything that reads like salaries or staff.
 * While Polarein can't be reached nothing is queued on disk: the next sync reads Tally again, and receipts are read from a
 * week before the last sync that got through.
 */
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = 1;
const CHUNK = 200;
const DAY = 86_400_000;
const INGEST = "/api/connectors/tally/ingest";
const DEFAULT_GROUPS = ["Sundry Debtors", "Sundry Creditors"];
// Polarein refuses these too (src/lib/automations/connector-fields.ts).
export const STAFF = /(?<![a-z0-9])(salar(y|ies)|wages?|payroll|pay[\s_-]?slips?|stipends?|remunerations?|bonus(es)?|provident|labou?r|epf|esic|(e\.?s\.?i|p\.?f)\.?[\s_-]+(payable|contribution|fund)|staff|employees?|imprest|drawings?)(?![a-z0-9])/i;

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
  // An answer that is cut short must not be read as "nothing is open".
  if (!text.includes("<ENVELOPE") || !/<\/ENVELOPE>[\s\0]*$/.test(text) || /<LINEERROR>/.test(text)) throw new Error("Tally could not answer. Is the company open, with the XML port on?");
  return text;
}

/**
 * An amount as Polarein takes it: positive means they owe you, negative means you owe them. Tally writes a debit as a
 * negative number, or with Dr; a foreign currency ends "= <home amount>". Null when it can't be read for certain: then
 * nothing is sent for it, never 0.
 */
export function parseAmount(text) {
  const value = String(text ?? "").slice(String(text ?? "").lastIndexOf("=") + 1);
  const m = /^\s*(-)?\s*(?:₹|\$|€|£|¥|Rs\.?|INR|USD|EUR|GBP|AED)?\s*(-)?\s*(\d{1,3}(?:,\d{2,3})*|\d+)(\.\d+)?\s*(Dr|Cr)?\s*$/i.exec(value);
  if (!m || (m[1] && m[2]) || ((m[1] || m[2]) && m[5])) return null;
  const n = Number(m[3].replace(/,/g, "") + (m[4] ?? ""));
  if (m[5]) return m[5].toLowerCase() === "dr" || !n ? n : -n;
  return m[1] || m[2] ? n : 0 - n;
}
const isoDate = (s) => (/^\d{8}$/.test(s ?? "") ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : undefined);
const tallyDate = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
function dueDate(billDate, credit) {
  const days = /^(\d{1,4})\s*Days?$/i.exec(credit ?? "");
  if (!days || !billDate) return isoDate(credit);
  return new Date(Date.parse(billDate) + Number(days[1]) * DAY).toISOString().slice(0, 10);
}

/** The name of the open company that was asked for, in Tally's own words. */
async function readCompany(tally, company) {
  const xml = await askTally(tally, exportRequest("PBSCompany", company, "<TYPE>Company</TYPE><FETCH>Name</FETCH><FILTER>PBSCurrentCompany</FILTER>", {
    formulas: `<SYSTEM TYPE="Formulae" NAME="PBSCurrentCompany">$Name = ##SVCurrentCompany</SYSTEM>`,
  }));
  const name = objects(xml, "COMPANY")[0]?.NAME;
  if (!name) throw new Error(`Tally does not have "${company}" open.`);
  return name;
}

/**
 * The ledgers whose own group is one of these: a sub-group counts only when it is ticked itself. `refused`: names the word
 * filter left out, for the admin at this computer only.
 */
async function readLedgers(tally, company, groups) {
  const ledgers = [];
  const refused = [];
  let unreadable = 0;
  for (const group of groups.filter((g) => !STAFF.test(g))) {
    const xml = await askTally(tally, exportRequest("PBSLedgers", company, `<TYPE>Ledger</TYPE><CHILDOF>${escapeXml(group)}</CHILDOF><FETCH>GUID, Name, Parent, ClosingBalance</FETCH>`));
    for (const l of objects(xml, "LEDGER")) {
      if (!l.NAME || l.PARENT !== group) continue;
      if (STAFF.test(l.NAME)) {
        refused.push(l.NAME);
        continue;
      }
      // Tally's own id keeps a renamed party the same party. An empty balance is a zero one; a missing one is not.
      const balance = l.CLOSINGBALANCE === "" ? 0 : parseAmount(l.CLOSINGBALANCE);
      if (l.GUID && balance === null) unreadable++;
      ledgers.push({ id: l.GUID, name: l.NAME, group, balance });
    }
  }
  return { ledgers, refused, unreadable };
}

/** Every bill of these parties. `open`: the ids still outstanding, readable or not; `parties`: whose bills that list covers. */
async function readBills(tally, company, parties) {
  const xml = await askTally(tally, exportRequest("PBSBills", company, "<TYPE>Bills</TYPE><FETCH>Name, Parent, BillDate, BillCreditPeriod, ClosingBalance</FETCH>"));
  const all = objects(xml, "BILL");
  // A bill that can't be told apart from the others means the answer doesn't say what is open.
  const complete = all.length === (xml.match(/<BILL[\s>/]/g) ?? []).length && all.every((b) => b.NAME && b.PARENT);
  const records = [];
  const open = [];
  const hidden = new Set();
  let unreadable = 0;
  for (const b of all) {
    const guid = parties.get(b.PARENT);
    if (!guid || !b.NAME) continue;
    if (STAFF.test(b.NAME)) {
      hidden.add(guid); // its number isn't sent, so its party's bills can't be settled
      continue;
    }
    const id = `${guid}|${b.NAME}`;
    open.push(id);
    const amount = parseAmount(b.CLOSINGBALANCE);
    if (amount === null) {
      unreadable++;
      continue;
    }
    const date = isoDate(b.BILLDATE);
    records.push({ id, party: b.PARENT, ref: b.NAME, date, dueDate: dueDate(date, b.BILLCREDITPERIOD), amount });
  }
  return { records, open, unreadable, parties: complete ? [...new Set(parties.values())].filter((g) => !hidden.has(g)) : [] };
}

/** 90 days every time: a receipt entered today may carry an old date. */
async function readReceipts(tally, company, parties, now) {
  const xml = await askTally(
    tally,
    exportRequest("PBSReceipts", company, "<TYPE>Voucher</TYPE><FETCH>GUID, Date, VoucherNumber, PartyLedgerName, Amount, IsCancelled</FETCH><FILTER>PBSIsReceipt</FILTER>", {
      from: tallyDate(new Date(now.getTime() - 90 * DAY)), to: tallyDate(now), formulas: `<SYSTEM TYPE="Formulae" NAME="PBSIsReceipt">$$IsReceipt:$VoucherTypeName</SYSTEM>`,
    }),
  );
  const records = [];
  const cancelled = [];
  let unreadable = 0;
  const vouchers = objects(xml, "VOUCHER");
  // Every voucher there is, whoever's: what is missing from this list was deleted in Tally. Null when it can't be trusted.
  const whole = vouchers.length === (xml.match(/<VOUCHER[\s>/]/g) ?? []).length && vouchers.every((v) => v.GUID);
  const seen = whole ? new Set(vouchers.map((v) => v.GUID)) : null;
  for (const v of vouchers) {
    // A cancelled voucher keeps its id and little else; only the id is sent, and only a row already there changes.
    if (v.GUID && v.ISCANCELLED === "Yes") {
      cancelled.push(v.GUID);
      continue;
    }
    if (!v.GUID || !parties.has(v.PARTYLEDGERNAME) || !isoDate(v.DATE)) continue;
    const amount = parseAmount(v.AMOUNT);
    if (amount === null) unreadable++;
    else records.push({ id: v.GUID, party: v.PARTYLEDGERNAME, number: v.VOUCHERNUMBER || undefined, date: isoDate(v.DATE), amount: Math.abs(amount) });
  }
  return { records, unreadable, cancelled, seen, from: new Date(now.getTime() - 90 * DAY).toISOString().slice(0, 10) };
}

/**
 * Of receipts missing from the last 90 days, which are really gone: asked for by id, over all dates, since one moved to an
 * older date is still a receipt. `control` is one that is certainly there: an answer without it says nothing. Null: Tally
 * couldn't say.
 */
async function goneReceipts(tally, company, ids, control, now) {
  const gone = [];
  try {
    for (let i = 0; i < ids.length; i += 50) {
      const asked = [...ids.slice(i, i + 50), ...(control ? [control] : [])];
      // An id is put into a formula: only one that can't change the formula is.
      if (!asked.every((id) => /^[\w-]+$/.test(id))) return null;
      const xml = await askTally(
        tally,
        exportRequest("PBSFindReceipts", company, "<TYPE>Voucher</TYPE><FETCH>GUID, Date, IsCancelled</FETCH><FILTER>PBSAsked</FILTER>", {
          from: "19700101", to: tallyDate(new Date(now.getTime() + 366 * DAY)), formulas: `<SYSTEM TYPE="Formulae" NAME="PBSAsked">${asked.map((id) => `$GUID = "${id}"`).join(" OR ")}</SYSTEM>`,
        }),
      );
      const found = new Map(objects(xml, "VOUCHER").map((v) => [v.GUID, v]));
      if (control && !found.has(control)) return null;
      gone.push(...ids.slice(i, i + 50).filter((id) => !found.has(id) || found.get(id).ISCANCELLED === "Yes"));
    }
  } catch {
    return null;
  }
  return gone;
}

/** The settle messages: each covers some parties and every open bill of theirs, so each stands alone. */
function settleParts({ open, parties }, log) {
  const byParty = new Map(parties.map((g) => [g, []]));
  for (const id of open) byParty.get(id.slice(0, id.indexOf("|")))?.push(id);
  const parts = [];
  for (const [party, ids] of byParty) {
    if (ids.length > 20_000) {
      log("A party has more than 20000 open bills: its paid bills are not marked.");
      continue;
    }
    let last = parts.at(-1);
    if (!last || last.open.length + ids.length > 5000 || last.parties.length >= 5000) parts.push((last = { records: [], open: [], parties: [] }));
    last.parties.push(party);
    last.open.push(...ids);
  }
  return parts;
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

const readState = (config) => (config.stateFile ? readFile(config.stateFile, "utf8").then(JSON.parse).catch(() => ({})) : Promise.resolve({}));
const tallyAt = (config) => config.tally ?? "http://127.0.0.1:9000";
function checkServer(config) {
  const server = new URL(config.server);
  if (server.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(server.hostname)) throw new Error("The server address must start with https://.");
}

/**
 * At this computer, once: every ledger group of the company, the usual two ticked, then the names that would be sent. Only the
 * connection token leaves the computer here. True when the person typed SEND.
 */
export async function setup(config, log = console.log, ask) {
  checkServer(config);
  const { company } = await askServer(config);
  const xml = await askTally(tallyAt(config), exportRequest("PBSGroups", company, "<TYPE>Group</TYPE><FETCH>Name, Parent</FETCH>"));
  const all = objects(xml, "GROUP").filter((g) => g.NAME);
  const offered = all.filter((g) => !STAFF.test(g.NAME));
  const before = (await readState(config)).approval;
  const ticked = new Set(offered.map((g) => g.NAME).filter((n) => (before?.company === company ? before.groups : DEFAULT_GROUPS).includes(n)));
  const list = () => offered.forEach((g, i) => log(`${i + 1}. [${ticked.has(g.NAME) ? "x" : " "}] ${g.NAME}${g.PARENT ? `  (under ${g.PARENT})` : ""}`));
  log(`Company: ${company}. Only the ledgers directly in a ticked group are sent.`);
  list();
  if (all.length > offered.length) log(`Never sent: ${all.filter((g) => STAFF.test(g.NAME)).map((g) => g.NAME).join(", ")}.`);
  for (;;) {
    const answer = (await ask("Numbers to tick or untick, or Enter to continue: ")).trim();
    if (!answer) break;
    for (const n of answer.split(/[\s,]+/)) {
      const name = offered[Number(n) - 1]?.NAME;
      if (name && !ticked.delete(name)) ticked.add(name);
    }
    list();
  }
  const groups = offered.map((g) => g.NAME).filter((n) => ticked.has(n));
  const { ledgers, refused } = await readLedgers(tallyAt(config), company, groups);
  if (refused.length) log(`Left out because they read like salaries or staff: ${refused.join(", ")}.`);
  log(`These ${ledgers.length} ledgers, with their balances, bills and receipts, would be sent (nothing has been sent):`);
  for (const l of ledgers) log(`  ${l.name}  (${l.group})`);
  if (!ledgers.length || (await ask("Type SEND to allow sending: ")).trim() !== "SEND") {
    log("Nothing was allowed.");
    return false;
  }
  // What receipts were sent before is kept, so one deleted meanwhile is still noticed.
  const kept = await readState(config);
  await writeFile(config.stateFile, JSON.stringify({ approval: { company, groups }, receipts: kept.approval?.company === company ? kept.receipts : undefined }));
  log(`Allowed. In Polarein, list the same ledger groups: ${groups.join(", ")}.`);
  return true;
}

/** config.json as Notepad or PowerShell may save it, with a byte order mark. */
export async function readConfig(file) {
  return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
}

/** One sync. Returns { ok, everyMinutes }. Throws only for a config that must not be used. */
export async function run(config, log = console.log, now = new Date()) {
  checkServer(config);
  let everyMinutes = 15;
  try {
    const state = await readState(config);
    if (!state.approval) {
      log("Nothing is sent yet. Run: node agent.mjs setup");
      return { ok: false, everyMinutes };
    }
    const settings = await askServer(config);
    everyMinutes = Number(settings.everyMinutes) || 60;
    if (settings.agentVersion > VERSION) log("A newer version of this agent is available. Download it from Polarein.");
    if (state.approval.company !== settings.company) {
      log("The company changed in Polarein. Run: node agent.mjs setup");
      return { ok: false, everyMinutes };
    }
    // Both must agree: ticked on this computer and listed in Polarein.
    const listed = new Set((settings.groups ?? []).map((g) => g.toLowerCase()));
    const groups = state.approval.groups.filter((g) => listed.has(g.toLowerCase()));
    const waiting = (settings.groups ?? []).filter((g) => !state.approval.groups.some((a) => a.toLowerCase() === g.toLowerCase()));
    if (waiting.length) log(`Listed in Polarein but not ticked on this computer (run setup): ${waiting.join(", ")}`);
    const tally = tallyAt(config);
    const company = await readCompany(tally, settings.company);
    const read = await readLedgers(tally, company, groups);
    if (read.refused.length) log(`Left out because they read like salaries or staff: ${read.refused.join(", ")}.`);
    if (read.ledgers.some((l) => !l.id)) log(`Left out, Tally gave no id: ${read.ledgers.filter((l) => !l.id).map((l) => l.name).join(", ")}.`);
    const ledgers = read.ledgers.filter((l) => l.id);
    const parties = new Map(ledgers.map((l) => [l.name, l.id]));
    let failed = 0;
    for (const kind of settings.kinds) {
      // One kind that is refused or can't be read doesn't stop the others.
      try {
        const got =
          kind === "bills" ? await readBills(tally, company, parties)
          : kind === "receipts" ? await readReceipts(tally, company, parties, now)
          : { records: ledgers.filter((l) => l.balance !== null), unreadable: read.unreadable };
        const total = { written: 0, unchanged: 0, skipped: 0, failed: 0, settled: 0, held: 0 };
        const post = async (body) => {
          const answer = await askServer(config, { company, kind, ...body });
          for (const k of Object.keys(total)) total[k] += answer[k] ?? 0;
          return answer;
        };
        for (let i = 0; i < got.records.length; i += CHUNK) await post({ records: got.records.slice(i, i + CHUNK) });
        if (got.unreadable) {
          await post({ records: [], unreadable: got.unreadable });
          log(`${kind}: ${got.unreadable} amounts could not be read and were not sent; their rows keep the old amount.`);
        }
        for (let i = 0; i < (got.cancelled?.length ?? 0); i += 5000) await post({ records: [], cancelled: got.cancelled.slice(i, i + 5000) });
        // Ledgers that were here last time: their rows are left alone, and the log says so once.
        if (kind === "ledgers") {
          const ids = read.ledgers.map((l) => l.id).filter(Boolean);
          const now = new Set(ids);
          const removed = (state.ledgers ?? []).filter((id) => !now.has(id)).length;
          if (removed) {
            await post({ records: [], removed });
            log(`${removed} ledgers are no longer in the ticked groups; their rows are left as they are.`);
          }
          state.ledgers = ids;
          await writeFile(config.stateFile, JSON.stringify(state));
        }
        // Receipts sent before and no longer in Tally, within the days just read: as good as cancelled.
        if (kind === "receipts" && got.seen) {
          const known = Object.entries(state.receipts ?? {}).filter(([, date]) => date >= got.from);
          const missing = known.filter(([id]) => !got.seen.has(id)).map(([id]) => id);
          const checked = missing.length ? await goneReceipts(tally, company, missing, got.seen.values().next().value, now) : [];
          if (!checked) log(`${missing.length} receipts are missing from the last 90 days and could not be checked in Tally; their amounts are left as they are.`);
          const deleted = checked ?? [];
          let held = 0;
          for (let i = 0; i < deleted.length; i += 5000) held += (await post({ records: [], cancelled: deleted.slice(i, i + 5000) })).held ?? 0;
          // While Polarein holds them back they are remembered, and asked again.
          // Found again (an older date): no longer watched. Unchecked or held: asked again next time.
          const wait = new Set(checked ? (held ? deleted : []) : missing);
          state.receipts = Object.fromEntries([...known.filter(([id]) => got.seen.has(id) || wait.has(id)), ...got.records.map((r) => [r.id, r.date])]);
          await writeFile(config.stateFile, JSON.stringify(state));
        }
        // So that the bills paid since the last sync go to 0: only for parties this answer covers in full.
        if (kind === "bills") for (const part of settleParts(got, log)) await post(part);
        failed += total.failed;
        log(`${kind}: ${got.records.length} read, ${total.written} written, ${total.unchanged} unchanged, ${total.skipped} skipped, ${total.settled} settled, ${total.failed} failed${total.held ? `, ${total.held} held back (see Settings, Connectors)` : ""}.`);
      } catch (e) {
        failed++;
        log(`${kind} failed: ${String(e?.message ?? e).split(config.token).join("***")}`);
      }
    }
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
  const file = path.resolve(args.find((a) => !a.startsWith("--") && a !== "setup") ?? path.join(here, "config.json"));
  const config = await readConfig(file);
  config.token = process.env.PBS_TALLY_TOKEN || config.token;
  config.stateFile ??= path.join(path.dirname(file), "state.json");
  if (!config.server || !config.token) throw new Error("config.json needs server and token.");
  if (args.includes("setup")) {
    const io = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!(await setup(config, console.log, (q) => io.question(q)))) process.exitCode = 1;
    } finally {
      io.close();
    }
    return;
  }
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

/*
 * 7.9 AU-7 Tally: the one address the agent (connectors/tally-agent) talks to, with its connection token. Read only: ledgers,
 * outstanding bills and receipts go into the tables an admin chose, through writeRow, as the person who chose them (checked at
 * every call); only rows that changed are written. Salary and staff ledgers are refused here as well as left out by the agent.
 * Names and amounts never reach a log line. No "server-only" import.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { translator } from "../../i18n/translator";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { cleanValue } from "../../lib/props/registry";
import { RowWriteError, writeRow } from "../automations/rows";
import { db, schema } from "../db";
import { hit } from "../rate-count";
import { loadProps } from "../table-engine";
import { logEvent, markFailed, markOk, type Connection } from "./connections";
import { answer, atAddress, runsAs } from "./inbound";

const say = translator(undefined, "connectors");
const { pages } = schema;

export const TALLY_KINDS = ["ledgers", "bills", "receipts"] as const;
export type TallyKind = (typeof TALLY_KINDS)[number];
/** What each kind brings, and the column types each value may go into. */
export const TALLY_FIELDS: Record<TallyKind, Record<string, string[]>> = {
  ledgers: { group: ["text"], balance: ["number"] },
  bills: { party: ["text"], ref: ["text"], date: ["date"], dueDate: ["date"], amount: ["number"] },
  receipts: { party: ["text"], number: ["text"], date: ["date"], amount: ["number"] },
};
export type TallyTable = { tableId: string; keyPropId: string; fields: Record<string, string> };
export type TallyConfig = { company: string; everyMinutes: number; tables: Partial<Record<TallyKind, TallyTable>> };
export const AGENT_VERSION = 1;

const MAX_BODY = 1024 * 1024;
const PER_MINUTE = 240;
const PARTY_GROUPS = new Set(["Sundry Debtors", "Sundry Creditors"]);
const STAFF = /salar|wage|payroll|pay[\s-]?slip|stipend|remuneration|bonus|provident|\bepf\b|\besic?\b/i;

const text = z.string().trim().min(1).max(500);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
const amount = z.number().finite();
const RECORDS = {
  ledgers: z.object({ id: text, name: text, group: text, primaryGroup: text, balance: amount }),
  bills: z.object({ id: text, party: text, ref: text, date: day, dueDate: day, amount }),
  receipts: z.object({ id: text, party: text, number: text.optional(), date: day, amount }),
};
const batch = z.object({ company: z.string().max(200), kind: z.enum(TALLY_KINDS), records: z.array(z.unknown()).max(500), open: z.array(z.string().max(1001)).max(20_000).optional() });

type Item = { key: string; title: string; data: Record<string, unknown> };
const PREFIX: Record<TallyKind, string> = { ledgers: "ledger:", bills: "bill:", receipts: "receipt:" };

/** A record as a row, or null when it must not be taken. */
function item(kind: TallyKind, raw: unknown): Item | null {
  const r = RECORDS[kind].safeParse(raw);
  if (!r.success) return null;
  const v = r.data as Record<string, string | number | undefined>;
  if ([v.name, v.group, v.party, v.ref].some((s) => typeof s === "string" && STAFF.test(s))) return null;
  if (kind === "ledgers" && !PARTY_GROUPS.has(String(v.primaryGroup))) return null;
  const title = kind === "ledgers" ? String(v.name) : kind === "bills" ? `${v.party} · ${v.ref}` : v.number ? `${v.number} · ${v.party}` : String(v.party);
  return { key: (PREFIX[kind] + v.id).slice(0, 1000), title: title.slice(0, 500), data: v };
}

/** The whole of GET and POST /api/connectors/tally/ingest. The token reaches nothing else. */
export async function receiveTally(request: Request): Promise<Response> {
  const token = /^Bearer ([\w-]+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  const done = await atAddress(token, ["tally"], (connection) => receive(connection, request));
  return done ?? answer(401, { ok: false, error: say("error.notAccepted") });
}

async function receive(connection: Connection, request: Request): Promise<Response> {
  if ((await hit(`tally-in:${connection.id}`, new Date(Math.floor(Date.now() / 60_000) * 60_000))) > PER_MINUTE) return answer(429, { ok: false, error: say("error.tooMany") });
  const config = connection.config as TallyConfig;
  if (request.method === "GET") {
    return answer(200, { ok: true, company: config.company, kinds: TALLY_KINDS.filter((k) => config.tables[k]), everyMinutes: config.everyMinutes, agentVersion: AGENT_VERSION });
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await cappedBytes(request, MAX_BODY)));
  } catch (e) {
    return isTooLarge(e) ? answer(413, { ok: false, error: say("error.unreadable") }) : answer(400, { ok: false, error: say("error.unreadable") });
  }
  const parsed = batch.safeParse(body);
  if (!parsed.success || JSON.stringify(parsed.data).includes("\\u0000")) return answer(400, { ok: false, error: say("error.invalid") });
  const { kind, records, open } = parsed.data;

  const refuse = async (sentence: string) => {
    await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary: sentence });
    await markFailed(connection.id, sentence, { revoked: true });
    return answer(409, { ok: false, error: sentence });
  };
  // Another company open in Tally must never overwrite this one's rows.
  if (parsed.data.company !== config.company) return refuse(say("log.otherCompany"));
  const target = config.tables[kind];
  if (!target) return refuse(say("log.kindNotChosen"));
  const user = await runsAs(connection, target.tableId);
  if (!user) return refuse(say("error.creatorNoAccess"));
  const props = new Map((await loadProps(db, target.tableId)).map((p) => [p.id, p]));
  // Without its key column every sync would add the same rows again.
  if (props.get(target.keyPropId)?.type !== "text") return refuse(say("log.keyGone"));
  const fields = Object.entries(target.fields).filter(([, propId]) => props.has(propId));

  const items = new Map<string, Item>();
  let skipped = 0;
  for (const raw of records) {
    const it = item(kind, raw);
    if (it) items.set(it.key.toLowerCase(), it);
    else skipped++;
  }

  const cell = sql<string>`lower(btrim(${pages.props} ->> ${target.keyPropId}::text))`;
  const there = and(eq(pages.workspaceId, connection.workspaceId), eq(pages.parentId, target.tableId), isNull(pages.deletedAt));
  const have = items.size
    ? await db.select({ id: pages.id, title: pages.title, props: pages.props, key: cell }).from(pages).where(and(there, sql`${cell} in ${[...items.keys()]}`)).orderBy(pages.createdAt, pages.id)
    : [];
  const byKey = new Map<string, (typeof have)[number]>();
  for (const row of have) if (!byKey.has(row.key)) byKey.set(row.key, row);

  const source = { kind: "connector" as const, id: connection.id, label: "Tally" };
  const base = { workspaceId: connection.workspaceId, tableId: target.tableId, actorId: user.id, source };
  const count = { written: 0, unchanged: 0, skipped, failed: 0, settled: 0 };
  let problem: string | null = null;
  const attempt = async (input: Parameters<typeof writeRow>[0]) => {
    try {
      await writeRow(input);
      return true;
    } catch (e) {
      if (!(e instanceof RowWriteError)) throw e;
      problem = e.message;
      count.failed++;
      return false;
    }
  };

  for (const [lower, it] of items) {
    const values = Object.fromEntries(fields.map(([name, propId]) => [propId, it.data[name] ?? null]));
    const row = byKey.get(lower);
    if (row && row.title === it.title && fields.every(([, propId]) => same(props.get(propId)!, (row.props as Record<string, unknown>)[propId], values[propId]))) {
      count.unchanged++;
      continue;
    }
    if (await attempt({ ...base, title: it.title, values, ...(row ? { rowId: row.id } : { key: { propId: target.keyPropId, value: it.key } }) })) count.written++;
  }

  // Bills that are no longer outstanding have been settled. Never on an empty list: that is what a closed company looks like.
  if (kind === "bills" && open?.length && target.fields.amount && props.has(target.fields.amount)) {
    const still = new Set(open.map((id) => (PREFIX.bills + id).slice(0, 1000).trim().toLowerCase()));
    const amountCell = sql<string | null>`${pages.props} ->> ${target.fields.amount}::text`;
    const rows = await db.select({ id: pages.id, key: cell }).from(pages).where(and(there, sql`${cell} like 'bill:%'`, sql`${amountCell} is not null and ${amountCell} <> '0'`));
    for (const r of rows) if (!still.has(r.key) && (await attempt({ ...base, rowId: r.id, values: { [target.fields.amount]: 0 } }))) count.settled++;
  }

  if (count.written || count.settled || count.failed || count.skipped) {
    const summary = say("log.tallySynced", { kind, written: count.written + count.settled, skipped: count.skipped, failed: count.failed });
    await logEvent({ connectionId: connection.id, direction: "in", status: count.failed ? "failed" : "ok", summary });
  }
  if (problem) await markFailed(connection.id, problem);
  else await markOk(connection.id);
  return answer(200, { ok: true, ...count });
}

/** Whether the cell already holds what this value would be saved as. */
function same(prop: Parameters<typeof cleanValue>[0], stored: unknown, value: unknown): boolean {
  try {
    return JSON.stringify(stored ?? null) === JSON.stringify((value === null ? null : cleanValue(prop, value)) ?? null);
  } catch {
    return false; // writeRow says why
  }
}

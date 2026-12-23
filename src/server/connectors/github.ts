/*
 * 7.9 AU-8 GitHub: the sign-in that claims an installation, and the app's webhook. A merged pull request moves the rows that
 * name it (their ID, as "PAY-7", in the branch or title; or its address pasted in a link or text column) in the tables an admin
 * chose, to the status they chose. Once per row and pull request, written by writeRow as the person who chose the table, checked
 * again at that moment. No "server-only" import.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { translator } from "../../i18n/translator";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { RowWriteError, writeRow } from "../automations/rows";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { hit } from "../rate-count";
import { loadProps } from "../table-engine";
import { auditConnection, createConnection, ConnectorError, cut, disconnect, logEvent, markFailed, markOk, type Connection } from "./connections";
import { canWrite, claimableAccount } from "./github-app";
import { answer, runsAs } from "./inbound";

const say = translator(undefined, "connectors");
const { connections: c, connectorEvents: ev, pages, workspaces } = schema;

export type GithubTable = { tableId: string; statusPropId: string; mergedValue: string };
export type GithubConfig = { tables?: GithubTable[] };

const MAX_BODY = 2 * 1024 * 1024;
const PER_MINUTE = 300;
const MAX_ROWS_PER_MERGE = 5;

/**
 * The end of the sign-in at GitHub. The installation id in the address is anyone's to type, so it counts only when the person
 * administers the GitHub account it is installed on (claimableAccount), and it belongs to one organisation at a time.
 */
export async function saveGithubInstall(user: { id: string; workspaceId: string }, grant: { code: string; redirectUri: string; installationId: string }): Promise<"ok" | "not_yours" | "not_admin" | "taken" | "failed"> {
  const claim = await claimableAccount(grant.code, grant.redirectUri, grant.installationId);
  if (typeof claim === "string") return claim;
  const found = { id: grant.installationId, account: claim.account };
  const taken = await asSystem(() =>
    db.select({ id: c.id }).from(c).where(and(eq(c.connectorKey, "github"), eq(c.externalId, found.id), ne(c.status, "disconnected"), ne(c.workspaceId, user.workspaceId))),
  );
  if (taken.length) return "taken";
  const before = await db.select().from(c).where(and(eq(c.workspaceId, user.workspaceId), eq(c.connectorKey, "github"), ne(c.status, "disconnected")));
  const same = before.find((x) => x.externalId === found.id);
  try {
    if (same)
      await db.transaction(async (tx) => {
        await tx.update(c).set({ status: "active", name: cut(found.account, 200), lastError: null, updatedAt: new Date() }).where(eq(c.id, same.id));
        await auditConnection(tx, same, "connector.reconnected", user.id);
      });
    else {
      // Installed again: the table rules of the last connection come along (access is still checked at every merge).
      const [last] = await db.select({ config: c.config, reach: c.reach }).from(c).where(and(eq(c.workspaceId, user.workspaceId), eq(c.connectorKey, "github"))).orderBy(desc(c.createdAt)).limit(1);
      await createConnection({ workspaceId: user.workspaceId, key: "github", name: found.account, createdBy: user.id, externalId: found.id, reach: last?.reach ?? { tables: [] }, config: last?.config ?? { tables: [] } });
    }
  } catch (e) {
    // Claimed by another organisation in the same moment: the unique index decides.
    if (((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23505") return "taken";
    throw e;
  }
  try {
    for (const old of before) if (old.id !== same?.id) await disconnect(user, old.id);
  } catch (e) {
    if (!(e instanceof ConnectorError)) throw e;
  }
  return "ok";
}

function signedByGithub(body: Uint8Array, header: string | null): boolean {
  const secret = process.env.GITHUB_APP_WEBHOOK_SECRET;
  const sent = /^sha256=([0-9a-f]{64})$/.exec(header ?? "")?.[1];
  if (!secret || !sent) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(body).digest(), Buffer.from(sent, "hex"));
}

type Payload = {
  action?: unknown;
  installation?: { id?: unknown };
  repository?: { id?: unknown; full_name?: unknown };
  pull_request?: { number?: unknown; merged?: unknown; title?: unknown; head?: { ref?: unknown }; user?: { login?: unknown } };
};

/** The whole of POST /api/connectors/github/webhook. */
export async function receiveGithub(request: Request): Promise<Response> {
  let body: Uint8Array;
  try {
    body = await cappedBytes(request, MAX_BODY);
  } catch (e) {
    return answer(isTooLarge(e) ? 413 : 400, { ok: false });
  }
  if (!signedByGithub(body, request.headers.get("x-hub-signature-256"))) return answer(401, { ok: false, error: say("error.notAccepted") });
  let payload: Payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(body)) as Payload;
  } catch {
    return answer(400, { ok: false, error: say("error.unreadable") });
  }
  const installation = String(payload?.installation?.id ?? "");
  if (!/^\d+$/.test(installation)) return answer(202, { ok: true, ignored: true });
  const [found] = await asSystem(() =>
    db
      .select({ c })
      .from(c)
      .innerJoin(workspaces, and(eq(workspaces.id, c.workspaceId), isNull(workspaces.deletedAt)))
      .where(and(eq(c.connectorKey, "github"), eq(c.externalId, installation), ne(c.status, "disconnected"))),
  );
  if (!found) return answer(202, { ok: true, ignored: true });
  const connection = found.c;
  return withWorkspace(connection.workspaceId, async () => {
    const event = request.headers.get("x-github-event");
    const isMerge = event === "pull_request" && payload.action === "closed" && payload.pull_request?.merged === true;
    // Only events that do something count: GitHub doesn't send a refused one again by itself.
    if (!isMerge && event !== "installation") return answer(200, { ok: true, ignored: true });
    if ((await hit(`github-in:${connection.id}`, new Date(Math.floor(Date.now() / 60_000) * 60_000))) > PER_MINUTE) return answer(429, { ok: false, error: say("error.tooMany") });
    if (event === "installation") {
      if (payload.action === "deleted" || payload.action === "suspend") {
        const sentence = say(payload.action === "deleted" ? "log.githubRemoved" : "log.githubSuspended");
        await markFailed(connection.id, sentence, { revoked: true });
        await logEvent({ connectionId: connection.id, direction: "in", status: "failed", summary: sentence });
      } else if (payload.action === "unsuspend") await markOk(connection.id);
      return answer(200, { ok: true });
    }
    try {
      return answer(200, { ok: true, moved: await merged(connection, payload) });
    } catch (e) {
      // GitHub shows the delivery as failed, and it can be sent again from there.
      console.error("[github] merge", (e as Error).name);
      return answer(500, { ok: false, error: say("log.failed") });
    }
  });
}

class Done extends Error {}

async function merged(connection: Connection, payload: Payload): Promise<number> {
  const repo = payload.repository;
  const pr = payload.pull_request!;
  const name = typeof repo?.full_name === "string" && /^[\w.-]+\/[\w.-]+$/.test(repo.full_name) ? repo.full_name.toLowerCase() : null;
  const number = Number(pr.number);
  if (!name || !Number.isSafeInteger(number) || !Number.isSafeInteger(Number(repo?.id))) return 0;
  const words = `${typeof pr.head?.ref === "string" ? pr.head.ref : ""}\n${typeof pr.title === "string" ? pr.title : ""}`.slice(0, 2000);
  // First what each table's rule reaches, then at most MAX_ROWS_PER_MERGE of them, the pasted addresses first.
  type Found = { rule: GithubTable; userId: string; rowId: string; linked: boolean };
  const found: Found[] = [];
  let stuck = false;
  for (const rule of (connection.config as GithubConfig).tables ?? []) {
    const user = await runsAs(connection, rule.tableId);
    const rows = user ? await rowsNamed(connection.workspaceId, rule.tableId, words, `github.com/${name}/pull/${number}`) : [];
    const status = user ? (await loadProps(db, rule.tableId)).find((p) => p.id === rule.statusPropId) : undefined;
    const problem = !user
      ? say("error.creatorNoAccess")
      : !status || (status.type !== "status" && status.type !== "select") || !status.options.some((o) => o.id === rule.mergedValue)
        ? say("log.statusGone", { name: status?.name ?? "?" })
        : null;
    if (problem) {
      stuck = true;
      // Said when a merge meets it; a table it doesn't name stays flagged as it is.
      if (!user || rows.length) await fail(problem, true);
      continue;
    }
    found.push(...rows.map((r) => ({ rule, userId: user!.id, ...r })));
  }
  // A branch or title is anyone's to write (an outsider's fork too): it counts only from someone who can push here.
  let chosen = found;
  let unasked = false;
  if (found.some((f) => !f.linked)) {
    const login = typeof pr.user?.login === "string" ? pr.user.login : "";
    const writer = await canWrite(connection.externalId!, repo!.full_name as string, login);
    if (!writer) {
      chosen = found.filter((f) => f.linked);
      unasked = writer === null;
      if (!unasked) await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary: say("log.notWriter") });
    }
  }
  chosen.sort((a, b) => Number(b.linked) - Number(a.linked));
  if (chosen.length > MAX_ROWS_PER_MERGE) await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary: say("log.tooManyRows") });

  let moved = 0;
  let failed = false;
  for (const { rule, userId, rowId } of chosen.slice(0, MAX_ROWS_PER_MERGE)) {
    // The same merge, delivered again (or a copy of it replayed), leaves the row as its people have it since.
    const key = `merge:${Number(repo!.id)}:${number}:${rowId}`;
    const [seen] = await db.select({ id: ev.id }).from(ev).where(and(eq(ev.connectionId, connection.id), eq(ev.externalEventId, key), eq(ev.status, "ok")));
    if (seen) continue;
    try {
      await writeRow({
        workspaceId: connection.workspaceId, tableId: rule.tableId, actorId: userId, rowId,
        source: { kind: "connector", id: connection.id, label: "GitHub" },
        values: { [rule.statusPropId]: rule.mergedValue },
        also: async (tx) => {
          const line = await logEvent({ connectionId: connection.id, direction: "in", status: "ok", summary: say("log.rowMoved", { pr: `${name}#${number}` }), rowIds: [rowId], externalEventId: key }, tx);
          if (line === "duplicate") throw new Done();
        },
      });
      moved++;
    } catch (e) {
      if (e instanceof Done) continue;
      if (!(e instanceof RowWriteError)) throw e;
      failed = true;
      await fail(e.message);
    }
  }
  // GitHub couldn't be asked who may write: not a "no". The delivery fails and can be sent again; rows already moved stay.
  if (unasked) throw new Error("GitHub could not be asked");
  // One good table must not say all is well while another is stuck.
  if (moved && !stuck && !failed) await markOk(connection.id);
  return moved;

  // `stuck`: no merge will work for this table until an admin acts, so they are told.
  async function fail(problem: string, needsAdmin = false) {
    const sentence = say("log.rowNotMoved", { problem });
    await logEvent({ connectionId: connection.id, direction: "in", status: "failed", summary: sentence });
    await markFailed(connection.id, sentence, { revoked: needsAdmin });
  }
}

/** Live rows of the table that name this pull request: `linked` by its address in a link or text column, else by their ID in `words`. */
async function rowsNamed(workspaceId: string, tableId: string, words: string, address: string): Promise<{ rowId: string; linked: boolean }[]> {
  const props = await loadProps(db, tableId);
  const live = and(eq(pages.workspaceId, workspaceId), eq(pages.parentId, tableId), isNull(pages.deletedAt));
  const found = new Map<string, boolean>();
  const linked = props.filter((p) => p.type === "url" || p.type === "text");
  if (linked.length) {
    const pattern = `${address.replace(/\./g, "\\.")}($|[^0-9])`;
    const any = sql.join(linked.map((p) => sql`lower(${pages.props} ->> ${p.id}::text) ~ ${pattern}`), sql` or `);
    for (const r of await db.select({ id: pages.id }).from(pages).where(and(live, sql`(${any})`)).orderBy(pages.rowNumber).limit(MAX_ROWS_PER_MERGE + 1)) found.set(r.id, true);
  }
  // Only an ID with a prefix: a bare number in a branch name means nothing.
  const numbers = props.flatMap((p) => {
    const prefix = p.type === "unique_id" ? p.config?.uniqueId?.prefix : undefined;
    return prefix ? [...words.matchAll(new RegExp(`(?<![A-Za-z0-9])${prefix}-(\\d{1,9})(?![0-9])`, "gi"))].map((m) => Number(m[1])) : [];
  });
  if (numbers.length)
    for (const r of await db.select({ id: pages.id }).from(pages).where(and(live, inArray(pages.rowNumber, numbers.slice(0, 50)))).orderBy(pages.rowNumber))
      if (!found.has(r.id)) found.set(r.id, false);
  return [...found].map(([rowId, l]) => ({ rowId, linked: l }));
}

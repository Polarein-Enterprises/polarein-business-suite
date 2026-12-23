import "server-only";
import { and, asc, inArray } from "drizzle-orm";
import { approvalConfig, approvalState, cleanVerification, trust, voteToggled, type Approval, type HistoryValue, type Signature, type Transition, statusHistory } from "@/lib/props/more";
import { groupOf } from "@/lib/props/registry";
import type { Prop, Row } from "@/lib/props/types";
import { db, schema } from "./db";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

const { statusTransitions } = schema;

/**
 * A user-bound cell (verification, approval, signature, vote) as the server stores it: the person is the one writing
 * (never what the client says), only listed approvers decide, and a vote changes only the voter's own id. Returns the
 * value to clean (trusted, so the registry accepts it) and the audit row to write, if the change is one.
 */
export function bindActor(user: Pick<CurrentUser, "id">, prop: Pick<Prop, "type" | "name" | "config">, before: unknown, value: unknown, now = new Date()): { value: unknown; audit?: { action: string; detail: Record<string, unknown> } } {
  if (value === null || value === undefined || value === "") {
    if (prop.type === "approval" && before) {
      if (!approvalConfig(prop.config).approvers.includes(user.id)) throw new AppError("FORBIDDEN", "Only the listed approvers can reset an approval.");
      return { value: null, audit: { action: "approval.reset", detail: {} } };
    }
    if (prop.type === "vote" && !voteToggled(before, null, user.id)) throw new AppError("FORBIDDEN", "You can only remove your own vote.");
    return { value: null };
  }
  const o = value as Record<string, unknown>;
  const at = now.toISOString();
  switch (prop.type) {
    case "verification": {
      const v = cleanVerification({ by: user.id, at, owner: typeof o?.owner === "string" ? o.owner : user.id });
      return { value: trust(v), audit: { action: "verification.verify", detail: { owner: v?.owner } } };
    }
    case "approval": {
      if (!approvalConfig(prop.config).approvers.includes(user.id)) throw new AppError("FORBIDDEN", approvalConfig(prop.config).approvers.length ? "Only the listed approvers can decide." : "No approvers are set for this column yet. Add them in Edit property.");
      const comment = typeof o?.comment === "string" ? o.comment.trim().slice(0, 1000) : "";
      const v: Approval = { state: o?.state as Approval["state"], by: user.id, at, ...(comment ? { comment } : {}) };
      if (approvalState(v) === "pending") throw new AppError("VALIDATION", "That isn't a valid approval.");
      return { value: trust(v), audit: { action: "approval.decide", detail: { state: v.state, ...(comment ? { comment } : {}) } } };
    }
    case "signature": {
      const v: Signature = { url: String(o?.url ?? ""), name: String(o?.name ?? "signature.png"), by: user.id, at };
      return { value: trust(v), audit: { action: "signature.sign", detail: { url: v.url } } };
    }
    case "vote":
      if (!voteToggled(before, value, user.id)) throw new AppError("FORBIDDEN", "You can only add or remove your own vote.");
      return { value: trust(value) };
    default:
      return { value };
  }
}

/**
 * Fills row.computed[propId] = HistoryValue (time in each status, cycle time) for every Status history column, read on
 * each read from status_transitions (written by the pages trigger), never stored. The column follows the Status column in
 * its config, else the table's first one.
 */
export async function attachStatusHistory<R extends Pick<Row, "id" | "props" | "computed" | "meta">>(rows: R[], props: Pick<Prop, "id" | "type" | "options" | "config">[]): Promise<R[]> {
  const hist = props.filter((p) => p.type === "status_history");
  if (!hist.length || !rows.length) return rows;
  const statuses = props.filter((p) => p.type === "status");
  const sourceOf = (p: (typeof hist)[number]) => statuses.find((s) => s.id === p.config?.statusHistory?.statusPropId) ?? statuses[0];
  const ids = [...new Set(hist.map((p) => sourceOf(p)?.id).filter((x): x is string => Boolean(x)))];
  if (!ids.length) return rows;
  const found = await db
    .select({ pageId: statusTransitions.pageId, propId: statusTransitions.propId, from: statusTransitions.fromOption, to: statusTransitions.toOption, at: statusTransitions.at })
    .from(statusTransitions)
    .where(and(inArray(statusTransitions.pageId, rows.map((r) => r.id)), inArray(statusTransitions.propId, ids)))
    .orderBy(asc(statusTransitions.at));
  const by = new Map<string, Transition[]>();
  for (const t of found) (by.get(`${t.pageId}:${t.propId}`) ?? by.set(`${t.pageId}:${t.propId}`, []).get(`${t.pageId}:${t.propId}`)!).push({ from: t.from, to: t.to, at: t.at.getTime() });
  const now = Date.now();
  return rows.map((r) => {
    const add: Record<string, HistoryValue> = {};
    for (const p of hist) {
      const s = sourceOf(p);
      if (!s) continue;
      const cur = r.props?.[s.id];
      const done = (id: string) => {
        const o = s.options.find((x) => x.id === id);
        return Boolean(o) && groupOf(s, o!) === "complete";
      };
      const h = statusHistory(Date.parse(r.meta.createdAt), typeof cur === "string" ? cur : null, by.get(`${r.id}:${s.id}`) ?? [], now, done);
      add[p.id] = { ...h, names: Object.fromEntries(s.options.map((o) => [o.id, o.name])), colors: Object.fromEntries(s.options.map((o) => [o.id, o.color])) };
    }
    return Object.keys(add).length ? { ...r, computed: { ...r.computed, ...add } } : r;
  });
}

/** Blockers (rows a "Blocked by" column links to) that aren't done: a Status in Complete, or a ticked Checkbox. */
export async function openBlockerIds(ids: string[], hidden: Set<string> = new Set()): Promise<string[]> {
  if (!ids.length) return [];
  const { pages, databaseProps } = schema;
  const rows = await db.select({ id: pages.id, parentId: pages.parentId, props: pages.props }).from(pages).where(inArray(pages.id, ids));
  const dbs = [...new Set(rows.map((r) => r.parentId).filter((x): x is string => Boolean(x)))];
  let cols = dbs.length ? await db.select().from(databaseProps).where(and(inArray(databaseProps.databasePageId, dbs), inArray(databaseProps.type, ["status", "checkbox"]))) : [];
  // AC-25: a column the reader can't see says nothing about whether a blocker is done.
  cols = cols.filter((c) => !hidden.has(c.id));
  return rows
    .filter((r) => {
      const mine = cols.filter((c) => c.databasePageId === r.parentId);
      const status = mine.find((c) => c.type === "status");
      if (status) {
        const o = status.options.find((x) => x.id === (r.props as Record<string, unknown> | null)?.[status.id]);
        return !(o && groupOf(status, o) === "complete");
      }
      const box = mine.find((c) => c.type === "checkbox");
      return box ? (r.props as Record<string, unknown> | null)?.[box.id] !== true : false;
    })
    .map((r) => r.id);
}

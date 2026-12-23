/* 7.9 AU-1, AU-6 sends one alert to the people resolveRecipients kept. Loaded by the collab process: no "server-only" import. */
import { and, arrayContains, eq, gte, inArray, isNull } from "drizzle-orm";
import { renderTemplate, templateFields, type Channel, type SlackTarget } from "../../lib/automations/types";
import { progressConfig, progressOf } from "../../lib/props/more";
import { REGISTRY, textOf } from "../../lib/props/registry";
import type { Prop } from "../../lib/props/types";
import { titleFor } from "../../lib/title";
import { resolveUserLocale } from "../../lib/format";
import { translator } from "../../i18n/translator";
import { accessNow } from "../access-sql";
import { postSlack } from "../connectors/slack";
import { db, schema } from "../db";
import { audienceOf, hiddenForAudience } from "../hidden-props";
import type { PinnedDeps } from "../net/pinned-request";
import { notify } from "../notify";
import { groupKeys } from "../../lib/notify/folding";
import type { AlertSubject, Recipient } from "./recipients";
import { currentRow } from "./recipients";
import { loadTable, type Snapshot, type Table } from "./judge";
import { askEachTime, type RowAccess } from "./row-access";

const { alertRuleFires, pages, rowLinks, users, workspaces } = schema;

export type AlertMessage = {
  workspaceId: string;
  /** The rule's (or workflow's) name. Push carries this and the row title only. */
  name: string;
  /**
   * One row, or the rows of an "N rows" message (more than 5 firings of a rule in a tick): that one says the name and the number,
   * with no template, titles or fields. Everyone in `recipients` may see all of them.
   */
  subjects: AlertSubject[];
  channels: Channel[];
  slackTarget: SlackTarget | null;
  /** {row.title} and {field:Name}; filled per person from the fields they may see. */
  template: string | null;
  /** Unique per message (rule or step id, row and fire key, or the firings grouped): the notification sourceId comes from it, so a retry tells nobody twice. */
  key: string;
  /** A retry of a firing: Slack was already told (alert_rule_fires.slack_told). The caller leaves out people already in `told`. */
  skipSlack?: boolean;
  /** Called as each person, and Slack, is done, so the firing records it at once. */
  onTold?: (userId: string) => Promise<void>;
  onSlack?: () => Promise<void>;
  /** 7.9 broken rules and Mute: the rule this comes from. */
  ruleId?: string;
  /** Who a Slack channel post speaks for (the rule's creator): nothing they can't see is posted. */
  createdBy?: string;
  /** The tick's memory of who can open what (row-access.ts). */
  access?: RowAccess;
};

/** Slack's transport, for tests (a local fake). */
export const slackDeps: { pinned?: PinnedDeps } = {};

/** What one reader gets of a row: its title and the template's fields, from the columns `shown` to them. */
async function words(table: Table, row: Snapshot, shown: Set<string>, template: string | null, readerId: string | null, people: Map<string, { name: string }>) {
  const { props, timeZone } = table;
  const ctx = { people, timeZone, now: new Date() };
  const titleProp = props.find((p) => p.config?.title || p.type === "title");
  // What the two are made from, kept with the alert: a column hidden later takes its text along (alert-access.ts).
  const titleCols: string[] = [];
  const title = titleProp && !shown.has(titleProp.id) ? "" : titleFor(row, props, (id) => (shown.has(id) && !titleCols.includes(id) && titleCols.push(id), shown.has(id)), ctx);
  const cols: string[] = [];
  if (!template) return { title, text: null, cols, titleCols };
  const fields: Record<string, string> = {};
  for (const name of templateFields(template)) {
    const p = props.find((x) => x.name === name);
    if (p && shown.has(p.id)) (fields[name] = await cellText(p, row, ctx, readerId)), cols.push(p.id);
  }
  return { title, text: renderTemplate(template, { rowTitle: title, fields }).trim() || null, cols, titleCols };
}

async function cellText(p: Prop, row: Snapshot, ctx: { people: Map<string, { name: string }>; timeZone: string }, readerId: string | null): Promise<string> {
  if (p.type === "relation") {
    // Linked rows are named only to someone who can open them; a channel gets none.
    if (!readerId) return "";
    const links = await db
      .select({ id: pages.id, title: pages.title })
      .from(rowLinks)
      .innerJoin(pages, eq(pages.id, rowLinks.toRowId))
      .where(and(eq(rowLinks.propId, p.id), eq(rowLinks.fromRowId, row.id), isNull(pages.deletedAt)));
    const names: string[] = [];
    for (const l of links) if ((await accessNow(db.$client, readerId, l.id)).level !== null) names.push(l.title);
    return names.join(", ");
  }
  if (p.type === "progress") {
    const v = progressOf(row, p.id, progressConfig(p.config));
    return v === null ? "" : `${v}%`;
  }
  const value = REGISTRY[p.type].read(row, p) as unknown;
  if (value && typeof value === "object" && "error" in value) return "";
  return textOf(p, value, ctx);
}

/** How many different rows an unread "N rows" item stands for: those told about since it was made, and these. */
async function rowsSince(ruleId: string, userId: string, since: Date, now: Snapshot[]): Promise<number> {
  const earlier = await db
    .selectDistinct({ id: alertRuleFires.rowId })
    .from(alertRuleFires)
    .where(and(eq(alertRuleFires.ruleId, ruleId), arrayContains(alertRuleFires.told, [userId]), gte(alertRuleFires.deliveredAt, since)));
  return new Set([...earlier.map((f) => f.id), ...now.map((r) => r.id)]).size;
}

/**
 * Builds the text per person (hidden fields removed), hands inbox, push and email to notify() (event alert.fired), and posts to
 * Slack. No Slack account or not connected: the inbox instead, said in `note`. `told`: how many people got it.
 * A client gets only their fieldIds. A Slack channel sees only fields visible to Member, Guest and the creator, and only rows the
 * creator can open.
 */
export async function deliverAlert(message: AlertMessage, recipients: Recipient[]): Promise<{ told: number; note: string | null }> {
  const { workspaceId, name, subjects, channels, slackTarget } = message;
  const say = translator(undefined, "events");
  const table = subjects[0] ? await loadTable(workspaceId, subjects[0].tableId) : null;
  if (!table) return { told: 0, note: say("alertNote.noRow") };
  const access = message.access ?? askEachTime;
  // Rows, not changes: one row that fired six times is one row, told as it was last.
  const each = [...new Map(subjects.map((s) => [s.rowId, s])).values()];
  const many = each.length > 1;
  const rows: Snapshot[] = [];
  for (const s of each) {
    const row = await currentRow(workspaceId, table.id, s.rowId);
    if (row) rows.push(row);
  }
  if (!rows.length) return { told: 0, note: say("alertNote.noRow") };
  const staff = await db.select({ id: users.id, name: users.name, role: users.role, settings: users.settings }).from(users).where(eq(users.workspaceId, workspaceId));
  const people = new Map(staff.map((u) => [u.id, u]));
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const template = many ? null : message.template;
  const notes = new Set<string>();
  let noAccount = 0;

  let channelFailed = false;
  const channel = slackTarget?.kind === "channel" && channels.includes("slack") ? slackTarget.channelId : null;
  if (channel && !message.skipSlack) {
    const creator = message.createdBy ? people.get(message.createdBy) : undefined;
    const open: Snapshot[] = [];
    if (creator) for (const r of rows) if ((await access(creator.id, r.id, table.id)).level !== null) open.push(r);
    if (!creator || !open.length) notes.add(say("alertNote.creatorCantOpen"));
    else {
      // What Member, Guest and the creator may all see.
      const hidden = new Set<string>();
      for (const audience of ["member", "guest", audienceOf(creator.role)] as const) for (const id of await hiddenForAudience(audience, workspaceId, table.id)) hidden.add(id);
      const shown = new Set(table.props.filter((p) => !hidden.has(p.id)).map((p) => p.id));
      const w = many ? null : await words(table, open[0], shown, template, null, people);
      const text = w ? [`${name}: ${w.title || say("noun.row")}`, w.text].filter(Boolean).join("\n") : `${name}: ${say("rows", { count: open.length })}`;
      const sent = await postSlack(workspaceId, { channelId: channel }, { text, url: `/p/${w ? open[0].id : table.id}` }, slackDeps.pinned);
      if (sent.ok) await message.onSlack?.();
      else {
        channelFailed = true;
        notes.add(say(sent.reason === "not_connected" ? "alertNote.notConnected" : "alertNote.slackFailed"));
      }
    }
  }

  const item = channels.includes("inbox") || channels.includes("push") || channels.includes("email");
  const only = channels.filter((c): c is "push" | "email" => c === "push" || c === "email");
  const dm = slackTarget?.kind !== "channel" && channels.includes("slack") && !message.skipSlack;
  let told = 0;
  // One person's failure doesn't stop the others; it is thrown at the end, so the firing is tried again for them.
  let failed: unknown;
  const one = async (r: Recipient) => {
    const person = people.get(r.userId);
    if (!person) return;
    let shown: Set<string>;
    if (r.fieldIds) shown = new Set(r.fieldIds);
    else {
      const hidden = await hiddenForAudience(audienceOf(person.role), workspaceId, table.id);
      shown = new Set(table.props.filter((p) => !hidden.has(p.id)).map((p) => p.id));
    }
    const t = translator(resolveUserLocale(person.settings, ws?.settings).language, "events");
    const w = many ? { title: t("rows", { count: rows.length }), text: null, cols: [], titleCols: [] } : await words(table, rows[0], shown, template, r.userId, people);
    // A client never opens a table or a row, so their item has no page.
    const target = many ? table.id : rows[0].id;
    const pageId = r.isClient ? null : !many || (await access(r.userId, table.id, table.id)).level !== null ? target : null;

    let fallback = false;
    let got = false;
    if (dm) {
      const sent = await postSlack(workspaceId, { userId: r.userId }, { text: [`${name}: ${w.title || say("noun.row")}`, w.text].filter(Boolean).join("\n"), url: pageId ? `/p/${pageId}` : "/inbox" }, slackDeps.pinned);
      if (sent.ok) got = true;
      else {
        fallback = true;
        if (sent.reason === "no_slack_user") noAccount++;
        else notes.add(say(sent.reason === "not_connected" ? "alertNote.notConnected" : "alertNote.slackFailed"));
      }
    }
    // The Inbox item and the record of it commit together: a crash leaves neither, so nobody is told twice.
    await db.transaction(async () => {
      if (item || fallback || channelFailed) {
        const done = await notify(db.$client, {
          workspaceId, userId: r.userId, event: "alert.fired", sourceId: `alert:${message.key}`, actorLabel: name, pageId, title: w.title,
          detail: w.text ? { message: w.text } : null, channels: only,
          params: { table_id: table.id, ...(message.ruleId ? { rule_id: message.ruleId } : {}), ...(w.cols.length ? { cols: w.cols.join(",") } : {}), ...(w.titleCols.length ? { title_cols: w.titleCols.join(",") } : {}), ...(many ? { rows: rows.length } : { row_id: rows[0].id }) },
          // Parts of one bulk change (a later tick's) join the unread item and add their rows to it.
          ...(many && message.ruleId ? { groupKey: groupKeys.alert(message.ruleId), foldRows: async (since: Date) => { const count = await rowsSince(message.ruleId!, r.userId, since, rows); return { rows: count, title: t("rows", { count }) }; } } : {}),
        });
        if (done.ok || done.skipped === "duplicate") got = true;
      }
      if (got) await message.onTold?.(r.userId);
    });
    if (got) told++;
  };
  for (const r of recipients) await one(r).catch((e) => (failed ??= e));
  if (failed) throw failed;
  if (noAccount) notes.add(say("alertNote.noSlack", { count: noAccount }));
  return { told, note: notes.size ? [...notes].join(" ") : null };
}

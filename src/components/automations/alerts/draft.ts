/* 7.9 the alert form's state: from nothing, from a ready-made rule, from a saved one, and what is still missing. Pure. */
import { DEFAULT_AT, READY_MADE, type Channel, type ReadyMadeKey, type Recipients, type SlackTarget, type TriggerKind } from "@/lib/automations/types";
import type { Prop } from "@/lib/props/types";
import type { FilterGroup } from "@/lib/views/spec";
import type { Draft, Named } from "./describe";

export type RuleDraft = Omit<Draft, "conditions"> & { id?: string; revision?: string; name: string; filter: FilterGroup; message: string; templateKey: ReadyMadeKey | null };

export const NOBODY: Recipients = { personProps: [], roles: [], userIds: [], rowClient: false };
export const NO_FILTER: FilterGroup = { op: "and", children: [] };

export const blank = (manage: boolean): RuleDraft => ({ name: "", scope: manage ? "table" : "personal", triggerKind: "enters_view", trigger: {}, filter: NO_FILTER, recipients: NOBODY, channels: ["inbox"] as Channel[], slackTarget: null, message: "", templateKey: null });

/** The trigger a kind starts with, once the person picks it. */
export const startTrigger = (kind: TriggerKind): RuleDraft["trigger"] => (kind === "date_reached" ? { offsetDays: -1, at: DEFAULT_AT } : kind === "number_crosses" ? { op: ">=" } : {});

export const NUMBER_TYPES = ["number", "formula", "rollup", "progress", "currency", "rating", "duration"];
export const CHANGE_TYPES = ["select", "status", "multi_select", "checkbox", "person", "approval", "text", "number"];

/** A ready-made rule filled in from this table's columns, or why it can't be offered (a key of readyMade.*). */
export function readyMade(key: ReadyMadeKey, name: string, o: { props: Prop[]; views: Named[]; activeViewId?: string | null; me: string; manage: boolean }): RuleDraft | string {
  const base = { ...blank(o.manage), name, templateKey: key, triggerKind: READY_MADE[key].triggerKind };
  const trigger: RuleDraft["trigger"] = { ...(READY_MADE[key].trigger as RuleDraft["trigger"]) };
  if (key === "enters_view") {
    const view = o.views.find((v) => v.id === o.activeViewId) ?? o.views[0];
    if (!view) return "needsView";
    return { ...base, scope: "personal", trigger: { viewId: view.id }, recipients: { ...NOBODY, userIds: [o.me] } };
  }
  if (!o.manage) return "needsFull";
  if (key === "due_tomorrow") {
    const date = o.props.find((p) => p.type === "date");
    const person = o.props.find((p) => p.type === "person");
    if (!date) return "needsDate";
    if (!person) return "needsPerson";
    return { ...base, trigger: { ...trigger, propId: date.id }, recipients: { ...NOBODY, personProps: [person.id] } };
  }
  if (key === "number_crosses") {
    const [used, of] = o.props.filter((p) => NUMBER_TYPES.includes(p.type));
    if (!of) return "needsNumbers";
    return { ...base, trigger: { ...trigger, propId: used.id, ofPropId: of.id }, recipients: { ...NOBODY, roles: ["owner"] } };
  }
  for (const p of o.props) {
    if (p.type === "approval") return { ...base, trigger: { propId: p.id, value: "approved" } };
    const option = p.type === "status" || p.type === "select" ? p.options.find((x) => x.name.toLowerCase() === "approved") : undefined;
    if (option) return { ...base, trigger: { propId: p.id, value: option.id } };
  }
  return "needsStatus";
}

/** What still stops saving: a key of form.*, or null. The server checks everything again. */
export function missing(d: RuleDraft): string | null {
  const t = d.trigger;
  if (!d.name.trim()) return "needName";
  const done =
    d.triggerKind === "enters_view" ? t.viewId
    : d.triggerKind === "date_reached" ? t.propId && Number.isInteger(t.offsetDays) && Math.abs(t.offsetDays!) <= 365 && t.at
    : d.triggerKind === "field_changed_to" ? t.propId && t.value !== undefined && t.value !== ""
    : t.propId && typeof t.value === "number" && Number.isFinite(t.value);
  if (!done) return "needTrigger";
  const r = d.recipients;
  if (d.scope === "table" && !(r.personProps.length || r.roles.length || r.userIds.length || r.rowClient)) return "needWho";
  if (!d.channels.length) return "needHow";
  if (d.channels.includes("slack") && d.scope === "table" && d.slackTarget?.kind === "channel" && !d.slackTarget.channelId) return "needChannel";
  return null;
}

/** What saveAlertRule takes. */
export function toInput(d: RuleDraft, tableId: string, me: string) {
  const personal = d.scope === "personal";
  const slack: SlackTarget | null = d.channels.includes("slack") ? (personal ? { kind: "dm" } : (d.slackTarget ?? { kind: "dm" })) : null;
  return {
    ...(d.id ? { id: d.id } : {}),
    ...(d.revision ? { revision: d.revision } : {}),
    tableId,
    name: d.name.trim(),
    scope: d.scope,
    triggerKind: d.triggerKind,
    triggerConfig: d.triggerKind === "number_crosses" ? { propId: d.trigger.propId, op: d.trigger.op ?? ">=", value: d.trigger.value, ...(d.trigger.ofPropId ? { ofPropId: d.trigger.ofPropId } : {}) } : d.trigger,
    filter: d.filter.children.length ? d.filter : null,
    recipients: personal ? { ...NOBODY, userIds: [me] } : d.recipients,
    channels: d.channels,
    slackTarget: slack,
    messageTemplate: d.message.trim() || null,
    templateKey: d.templateKey,
  };
}

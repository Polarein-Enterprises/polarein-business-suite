/*
 * 7.9 AU-1: what a rule will do, in one plain sentence, as the person builds it. Pure; the words are messages/en/alerts.json.
 */
import type { Channel, Recipients, SlackTarget, TriggerKind } from "@/lib/automations/types";
import type { Prop } from "@/lib/props/types";

export type Words = (key: string, values?: Record<string, string | number>) => string;
export type Named = { id: string; name: string };
export type Draft = {
  triggerKind: TriggerKind;
  trigger: { viewId?: string; propId?: string; offsetDays?: number; at?: string; value?: unknown; op?: ">=" | "<="; ofPropId?: string };
  /** The extra conditions in words (conditionWords); empty when there are none. */
  conditions: string;
  scope: "table" | "personal";
  recipients: Recipients;
  channels: Channel[];
  slackTarget: SlackTarget | null;
};

/** The label of a value a column is compared with. */
export function valueLabel(t: Words, prop: Prop | undefined, value: unknown, people: Named[]): string {
  if (value === undefined || value === "") return t("blank");
  if (typeof value === "boolean") return t(value ? "checked" : "unchecked");
  const option = prop?.options.find((o) => o.id === value);
  if (option) return option.name;
  if (prop?.type === "person") return people.find((p) => p.id === value)?.name ?? t("blank");
  if (prop?.type === "approval") return t(`approval.${String(value)}`);
  return String(value);
}

const list = (items: string[], locale: string) => new Intl.ListFormat(locale, { type: "conjunction" }).format(items);

export function describeWhen(t: Words, d: Pick<Draft, "triggerKind" | "trigger">, props: Prop[], views: Named[], people: Named[]): string {
  const { trigger } = d;
  const column = (id?: string) => props.find((p) => p.id === id)?.name ?? t("aColumn");
  if (d.triggerKind === "enters_view") return t("when.enters", { view: views.find((v) => v.id === trigger.viewId)?.name || t("blank") });
  if (d.triggerKind === "date_reached") {
    const days = trigger.offsetDays ?? 0;
    const values = { column: column(trigger.propId), days: Math.abs(days), at: trigger.at ?? "" };
    return t(days === 0 ? "when.onDate" : days < 0 ? "when.beforeDate" : "when.afterDate", values);
  }
  const prop = props.find((p) => p.id === trigger.propId);
  if (d.triggerKind === "field_changed_to") return t("when.changes", { column: column(trigger.propId), value: valueLabel(t, prop, trigger.value, people) });
  const n = typeof trigger.value === "number" && Number.isFinite(trigger.value) ? trigger.value : null;
  const value = n === null ? t("blank") : trigger.ofPropId ? t("percentOf", { percent: Math.round(n * 1000) / 10, column: column(trigger.ofPropId) }) : String(n);
  return t(trigger.op === "<=" ? "when.drops" : "when.reaches", { column: column(trigger.propId), value });
}

export function describeWho(t: Words, d: Pick<Draft, "scope" | "recipients">, props: Prop[], people: Named[], locale: string): string {
  if (d.scope === "personal") return t("who.you");
  const r = d.recipients;
  const names = [
    ...r.personProps.map((id) => t("who.column", { column: props.find((p) => p.id === id)?.name ?? t("aColumn") })),
    ...r.roles.map((role) => t(`who.${role}`)),
    ...r.userIds.map((id) => people.find((p) => p.id === id)?.name ?? t("who.someone")),
    ...(r.rowClient ? [t("who.client")] : []),
  ];
  return names.length ? list(names, locale) : t("blank");
}

export function describeRule(t: Words, d: Draft, props: Prop[], views: Named[], people: Named[], channelNames: Named[], locale: string): string {
  const how = d.channels.map((c) => (c === "slack" && d.slackTarget?.kind === "channel" && d.scope === "table" ? t("how.channel", { channel: channelNames.find((x) => x.id === (d.slackTarget as { channelId: string }).channelId)?.name ?? t("blank") }) : t(`how.${c}`)));
  const when = describeWhen(t, d, props, views, people) + (d.conditions ? t("onlyIf", { condition: d.conditions }) : "");
  return t("sentence", { when, who: describeWho(t, d, props, people, locale), how: how.length ? list(how, locale) : t("blank") });
}

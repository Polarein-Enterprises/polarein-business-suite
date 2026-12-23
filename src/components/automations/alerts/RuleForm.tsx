"use client";

/* 7.9 AU-1: the new and edit form of one alert. Its state lives in AlertsDialog; this only edits it. */
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { Input, Textarea } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import type { Person } from "@/components/database/cells";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { selectClass } from "@/components/database/toolbar/styles";
import { CHANNELS, TEMPLATE_MAX, TRIGGER_KINDS, type TriggerKind } from "@/lib/automations/types";
import type { Prop } from "@/lib/props/types";
import { alertSlackChannels } from "@/server/alert-actions";
import { ConditionPicker } from "../ConditionPicker";
import { Chip, ChipGroup, RecipientPicker } from "../RecipientPicker";
import { conditionWords } from "@/lib/automations/condition-words";
import { describeRule, valueLabel, type Named, type Words } from "./describe";
import { CHANGE_TYPES, NUMBER_TYPES, startTrigger, type RuleDraft } from "./draft";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <fieldset className="grid min-w-0 gap-2 border-t border-line pt-3">
    <legend className="float-left mb-2 w-full text-sm font-semibold text-ink">{label}</legend>
    <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
  </fieldset>
);

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; name: string }[] }) {
  const t = useTranslations("alerts.form");
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cx(selectClass, "max-w-full max-sm:w-full")}>
      {options.some((o) => o.id === value) ? null : <option value={value}>{t("choose")}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
}

export function RuleForm({ tableId, draft, onChange, props, views, people, valuePeople, manage, slack }: {
  tableId: string;
  draft: RuleDraft;
  onChange: (d: RuleDraft) => void;
  props: Prop[];
  /** Views this rule may watch. */
  views: (Named & { personal?: boolean })[];
  /** Who a table rule can tell. */
  people: Named[];
  /** Who a condition can compare with. */
  valuePeople: Person[];
  manage: boolean;
  slack: boolean;
}) {
  const t = useTranslations("alerts.form");
  const words = useTranslations("alerts") as unknown as Words;
  const rules = useTranslations("databaseViews") as unknown as Words;
  const locale = useLocale();
  const [channels, setChannels] = useState<Named[] | null>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  const table = draft.scope === "table";
  const toChannel = table && draft.channels.includes("slack") && draft.slackTarget?.kind === "channel";
  useEffect(() => {
    if (!toChannel || channels) return;
    alertSlackChannels(tableId).then((r) => setChannels(r.ok ? r.data : []), () => setChannels([]));
  }, [toChannel, channels, tableId]);

  const set = (over: Partial<RuleDraft>) => onChange({ ...draft, ...over });
  const trig = (over: Partial<RuleDraft["trigger"]>) => set({ trigger: { ...draft.trigger, ...over } });
  const { trigger } = draft;
  const column = props.find((p) => p.id === trigger.propId);
  const columns = (ok: (p: Prop) => boolean) => props.filter(ok);
  // A table's rule watches shared views only; a personal one may watch my own too.
  const watchable = views.filter((v) => !table || !v.personal);

  const values: Named[] =
    column?.type === "checkbox" ? [true, false].map((v) => ({ id: String(v), name: valueLabel(words, column, v, people) }))
    : column?.type === "approval" ? ["pending", "approved", "changes", "rejected"].map((v) => ({ id: v, name: valueLabel(words, column, v, people) }))
    : column?.type === "person" ? people
    : (column?.options ?? []);

  const insert = (token: string) => {
    const el = message.current;
    const at = el?.selectionStart ?? draft.message.length;
    const before = draft.message.slice(0, at);
    set({ message: (before + (before && !/\s$/.test(before) ? " " : "") + token + draft.message.slice(el?.selectionEnd ?? at)).slice(0, TEMPLATE_MAX) });
    el?.focus();
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <label className="grid gap-1.5 text-xs font-medium text-ink-3">
        {t("name")}
        <Input value={draft.name} maxLength={120} autoFocus={!draft.name} onChange={(e) => set({ name: e.target.value })} />
      </label>

      {manage && !draft.id ? (
        <Segmented label={t("scope")} value={draft.scope} onChange={(scope) => set({ scope })} options={[{ value: "table", label: t("table") }, { value: "personal", label: t("personal") }]} />
      ) : null}

      <Row label={t("when")}>
        <Pick label={t("trigger")} value={draft.triggerKind} onChange={(k) => set({ triggerKind: k as TriggerKind, trigger: startTrigger(k as TriggerKind) })} options={TRIGGER_KINDS.map((k) => ({ id: k, name: words(`trigger.${k}`) }))} />
        {draft.triggerKind === "enters_view" ? <Pick label={t("view")} value={trigger.viewId ?? ""} onChange={(viewId) => trig({ viewId })} options={watchable} /> : null}
        {draft.triggerKind === "date_reached" ? (
          <>
            <Pick label={t("column")} value={trigger.propId ?? ""} onChange={(propId) => trig({ propId })} options={columns((p) => p.type === "date")} />
            <Pick
              label={t("timing")}
              value={!trigger.offsetDays ? "on" : trigger.offsetDays < 0 ? "before" : "after"}
              onChange={(v) => trig({ offsetDays: v === "on" ? 0 : (v === "before" ? -1 : 1) * (Math.abs(trigger.offsetDays ?? 0) || 1) })}
              options={[{ id: "on", name: t("onDay") }, { id: "before", name: t("before") }, { id: "after", name: t("after") }]}
            />
            {trigger.offsetDays ? <Input type="number" min={1} max={365} aria-label={t("days")} className="w-20!" value={Math.abs(trigger.offsetDays)} onChange={(e) => trig({ offsetDays: Math.sign(trigger.offsetDays!) * Math.min(365, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} /> : null}
            <Input type="time" aria-label={t("at")} className="w-32!" value={trigger.at ?? ""} onChange={(e) => trig({ at: e.target.value })} />
          </>
        ) : null}
        {draft.triggerKind === "field_changed_to" ? (
          <>
            <Pick label={t("column")} value={trigger.propId ?? ""} onChange={(propId) => trig({ propId, value: undefined })} options={columns((p) => CHANGE_TYPES.includes(p.type))} />
            {!column ? null : column.type === "text" || column.type === "number" ? (
              <Input aria-label={t("value")} type={column.type === "number" ? "number" : "text"} className="w-40!" defaultValue={String(trigger.value ?? "")} key={column.id} onChange={(e) => trig({ value: column.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value })} />
            ) : (
              <Pick label={t("value")} value={trigger.value === undefined ? "" : String(trigger.value)} onChange={(v) => trig({ value: column.type === "checkbox" ? v === "true" : v })} options={values} />
            )}
          </>
        ) : null}
        {draft.triggerKind === "number_crosses" ? (
          <>
            <Pick label={t("column")} value={trigger.propId ?? ""} onChange={(propId) => trig({ propId })} options={columns((p) => NUMBER_TYPES.includes(p.type))} />
            <Pick label={t("direction")} value={trigger.op ?? ">="} onChange={(op) => trig({ op: op as ">=" | "<=" })} options={[{ id: ">=", name: t("atLeast") }, { id: "<=", name: t("atMost") }]} />
            <Input
              type="number"
              step="any"
              aria-label={trigger.ofPropId ? t("percent") : t("amount")}
              className="w-28!"
              key={trigger.ofPropId ? "percent" : "plain"}
              defaultValue={typeof trigger.value === "number" ? String(trigger.ofPropId ? Math.round(trigger.value * 1000) / 10 : trigger.value) : ""}
              onChange={(e) => trig({ value: e.target.value === "" ? undefined : Number(e.target.value) / (trigger.ofPropId ? 100 : 1) })}
            />
            {trigger.ofPropId ? <span className="text-sm text-ink-2">%</span> : null}
            <Pick
              label={t("of")}
              value={trigger.ofPropId ?? ""}
              onChange={(of) => trig({ ofPropId: of || undefined, value: undefined })}
              options={[{ id: "", name: t("plain") }, ...columns((p) => NUMBER_TYPES.includes(p.type) && p.id !== trigger.propId)]}
            />
          </>
        ) : null}
      </Row>

      <Row label={t("onlyWhen")}>
        <ConditionPicker filter={draft.filter} onChange={(filter) => set({ filter })} props={props} people={valuePeople} quiet />
      </Row>

      <Row label={t("tell")}>
        {table ? <RecipientPicker value={draft.recipients} onChange={(recipients) => set({ recipients })} columns={props.filter((p) => p.type === "person")} people={people} /> : <span className="text-sm text-ink-2">{t("youOnly")}</span>}
      </Row>

      <Row label={t("by")}>
        {CHANNELS.map((c) => (
          <Chip
            key={c}
            on={draft.channels.includes(c)}
            disabled={c === "slack" && !slack && !draft.channels.includes("slack")}
            title={c === "slack" && !slack ? t("slackOff") : undefined}
            onClick={() => set({ channels: draft.channels.includes(c) ? draft.channels.filter((x) => x !== c) : CHANNELS.filter((x) => x === c || draft.channels.includes(x)), ...(c === "slack" ? { slackTarget: { kind: "dm" as const } } : {}) })}
          >
            {c === "slack" ? <ServiceLogo id="slack" size={16} /> : t(c)}
          </Chip>
        ))}
        {table && draft.channels.includes("slack") ? (
          <div className="flex basis-full flex-wrap items-center gap-2">
            <ChipGroup label={t("slackTo")}>
              <Chip on={!toChannel} onClick={() => set({ slackTarget: { kind: "dm" } })}>{t("dm")}</Chip>
              <Chip on={toChannel} onClick={() => set({ slackTarget: { kind: "channel", channelId: "" } })}>{t("channel")}</Chip>
            </ChipGroup>
            {!toChannel || !channels ? null : channels.length ? (
              <Pick label={t("channel")} value={draft.slackTarget?.kind === "channel" ? draft.slackTarget.channelId : ""} onChange={(channelId) => set({ slackTarget: { kind: "channel", channelId } })} options={channels.map((c) => ({ id: c.id, name: `#${c.name}` }))} />
            ) : (
              <span className="text-sm text-ink-3">{t("noChannels")}</span>
            )}
          </div>
        ) : null}
      </Row>

      <Row label={t("message")}>
        <Textarea ref={message} aria-label={t("message")} rows={2} maxLength={TEMPLATE_MAX} value={draft.message} onChange={(e) => set({ message: e.target.value })} />
        <ChipGroup label={t("insert")}>
          <Chip on={false} onClick={() => insert("{row.title}")}>{t("rowTitle")}</Chip>
          {props.filter((p) => p.type !== "title" && p.type !== "button" && !/[{}]/.test(p.name)).map((p) => (
            <Chip key={p.id} on={false} onClick={() => insert(`{field:${p.name}}`)}>
              {p.name}
            </Chip>
          ))}
        </ChipGroup>
      </Row>

      <p data-testid="alert-sentence" aria-live="polite" className="sticky bottom-0 z-10 rounded-md bg-surface-sunken px-3 py-2 text-sm text-ink">
        {describeRule(words, { ...draft, conditions: conditionWords(rules, draft.filter, props, people, (count) => words("more", { count })) }, props, views, people, (channels ?? []), locale)}
      </p>
    </div>
  );
}

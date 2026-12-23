"use client";

/*
 * 7.9 AU-13: one step's settings. "Done" puts them in the draft; they may be unfinished, publishing says what is missing.
 * The workflow's own Save keeps the draft.
 */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { IconClose } from "@/components/ui/icons";
import { CHANNELS, DEFAULT_AT, WORKFLOW_TRIGGER_KINDS, type Channel, type Recipients, type SlackTarget } from "@/lib/automations/types";
import type { Prop } from "@/lib/props/types";
import type { FilterGroup } from "@/lib/views/spec";
import { CHANGE_TYPES, NO_FILTER, NOBODY, NUMBER_TYPES } from "../alerts/draft";
import { ConditionPicker, conditionProblem } from "../ConditionPicker";
import { Chip, ChipGroup, RecipientPicker } from "../RecipientPicker";
import { Field, FILLABLE, Select, Template, ValueField } from "./fields";
import type { Step } from "./graph";
import type { Options, TableOption } from "./options";

type Config = Record<string, unknown>;

export function StepDialog({ step, triggerTableId, options, removes, onApply, onRemove, onClose }: {
  step: Step;
  triggerTableId: string | undefined;
  options: Options;
  /** How many other steps removing this one would take with it. */
  removes: number;
  onApply: (config: Config) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("workflows.step");
  const types = useTranslations("workflows.type");
  const [config, setConfig] = useState<Config>(step.config);
  const dirty = JSON.stringify(config) !== JSON.stringify(step.config);
  const mayLeave = () => !dirty || confirm(t("discard"));
  const table = options.tables.find((x) => x.id === triggerTableId);
  const broken = step.type === "condition" && table && config.filter ? conditionProblem(config.filter as FilterGroup, table.props, options.people) !== null : false;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      beforeClose={mayLeave}
      title={types(step.type)}
      className="max-w-2xl!"
      footer={
        <>
          {onRemove ? (
            <Button variant="ghost" className="mr-auto text-danger-ink max-sm:h-11" onClick={() => (!removes || confirm(t("confirmRemove", { count: removes }))) && onRemove()}>
              {t("remove")}
            </Button>
          ) : null}
          <Button className="max-sm:h-11" onClick={() => mayLeave() && onClose()}>{t("cancel")}</Button>
          <Button variant="primary" className="max-sm:h-11" disabled={broken} onClick={() => onApply(config)}>{t("apply")}</Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        <StepFields type={step.type} config={config} onChange={setConfig} table={table} options={options} />
      </div>
    </Dialog>
  );
}

function StepFields({ type, config, onChange, table: started, options }: { type: Step["type"]; config: Config; onChange: (c: Config) => void; table: TableOption | undefined; options: Options }) {
  // The trigger's own table is the one being chosen here; every other step reads the trigger's.
  const table = type === "trigger" ? options.tables.find((x) => x.id === config.tableId) : started;
  const t = useTranslations("workflows.step");
  const triggers = useTranslations("workflows.trigger");
  const channelName = useTranslations("alerts.form");
  const set = (over: Config) => onChange({ ...config, ...over });
  const str = (k: string) => String(config[k] ?? "");
  const tables = options.tables.map((x) => ({ id: x.id, name: x.title || t("cantOpen") }));
  const columns = (ok: (p: Prop) => boolean) => (table?.props ?? []).filter(ok);
  const needTable = <p className="text-sm text-ink-3">{t("needTable")}</p>;

  if (type === "trigger") {
    const kind = str("kind");
    const tableId = str("tableId");
    const column = table?.props.find((p) => p.id === config.propId);
    // A new kind or table starts again: what was chosen belonged to the old one.
    const start = (k: string, id: string) => onChange(k === "schedule" ? { kind: k, every: "day", at: DEFAULT_AT } : { kind: k, ...(id ? { tableId: id } : {}), ...(k === "date_reached" ? { offsetDays: 0, at: DEFAULT_AT } : k === "number_crosses" ? { op: ">=" } : {}) });
    const own = options.tables.find((x) => x.id === tableId);
    const offset = Number(config.offsetDays ?? 0);
    const values =
      column?.type === "checkbox" ? [{ id: "true", name: t("yes") }, { id: "false", name: t("no") }] : column?.type === "person" ? options.people : (column?.options ?? []);
    return (
      <>
        <Select label={t("startsWhen")} value={kind} onChange={(k) => start(k, tableId)} options={WORKFLOW_TRIGGER_KINDS.map((k) => ({ id: k, name: triggers(k) }))} />
        {kind && kind !== "schedule" ? <Select label={t("table")} value={tableId} onChange={(id) => start(kind, id)} options={tables} /> : null}
        {kind && kind !== "schedule" && options.moreTables ? <p className="text-sm text-ink-3">{t("moreTables", { count: options.moreTables })}</p> : null}
        {kind === "enters_view" && own ? <Select label={t("view")} value={str("viewId")} onChange={(viewId) => set({ viewId })} options={own.views} /> : null}
        {kind === "form_submitted" && own ? <Select label={t("form")} value={str("formId")} onChange={(formId) => set({ formId })} options={own.forms} /> : null}
        {kind === "webhook" && own ? <Select label={t("webhook")} value={str("endpointId")} onChange={(endpointId) => set({ endpointId })} options={own.incoming} /> : null}
        {kind === "date_reached" && table ? (
          <>
            <Select label={t("column")} value={str("propId")} onChange={(propId) => set({ propId })} options={columns((p) => p.type === "date")} />
            <Select
              label={t("timing")}
              value={!offset ? "on" : offset < 0 ? "before" : "after"}
              onChange={(v) => set({ offsetDays: v === "on" ? 0 : (v === "before" ? -1 : 1) * (Math.abs(offset) || 1) })}
              options={[{ id: "on", name: t("onDay") }, { id: "before", name: t("before") }, { id: "after", name: t("after") }]}
            />
            {offset ? (
              <Field label={t("days")}>
                <Input type="number" min={1} max={365} value={Math.abs(offset)} onChange={(e) => set({ offsetDays: Math.sign(offset) * Math.min(365, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
              </Field>
            ) : null}
            <Field label={t("at")}>
              <Input type="time" value={str("at")} onChange={(e) => set({ at: e.target.value })} />
            </Field>
          </>
        ) : null}
        {kind === "field_changed_to" && table ? (
          <>
            <Select label={t("column")} value={str("propId")} onChange={(propId) => set({ propId, value: undefined })} options={columns((p) => CHANGE_TYPES.includes(p.type))} />
            {!column ? null : column.type === "text" || column.type === "number" ? (
              <Field label={t("value")}>
                <Input key={column.id} type={column.type === "number" ? "number" : "text"} value={str("value")} onChange={(e) => set({ value: column.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value })} />
              </Field>
            ) : (
              <Select label={t("value")} value={config.value === undefined ? "" : String(config.value)} onChange={(v) => set({ value: column.type === "checkbox" ? v === "true" : v })} options={values} />
            )}
          </>
        ) : null}
        {kind === "number_crosses" && table ? (
          <>
            <Select label={t("column")} value={str("propId")} onChange={(propId) => set({ propId })} options={columns((p) => NUMBER_TYPES.includes(p.type))} />
            <Select label={t("direction")} value={str("op")} onChange={(op) => set({ op })} options={[{ id: ">=", name: t("atLeast") }, { id: "<=", name: t("atMost") }]} />
            <Field label={config.ofPropId ? t("percent") : t("amount")}>
              <Input
                key={config.ofPropId ? "percent" : "plain"}
                type="number"
                step="any"
                defaultValue={typeof config.value === "number" ? (config.ofPropId ? Math.round(config.value * 1000) / 10 : config.value) : ""}
                onChange={(e) => set({ value: e.target.value === "" ? undefined : Number(e.target.value) / (config.ofPropId ? 100 : 1) })}
              />
            </Field>
            <Select
              label={t("of")}
              value={str("ofPropId")}
              onChange={(of) => {
                const next: Config = { ...config, ofPropId: of, value: undefined };
                if (!of) delete next.ofPropId;
                onChange(next);
              }}
              options={[{ id: "", name: t("plain") }, ...columns((p) => NUMBER_TYPES.includes(p.type) && p.id !== config.propId)]}
            />
          </>
        ) : null}
        {kind === "schedule" ? (
          <>
            <Select
              label={t("every")}
              value={str("every")}
              onChange={(every) => onChange({ kind, every, at: str("at") || DEFAULT_AT, ...(every === "week" ? { weekday: 1 } : every === "month" ? { monthDay: 1 } : {}) })}
              options={(["day", "week", "month"] as const).map((e) => ({ id: e, name: t(e) }))}
            />
            {config.every === "week" ? <Select label={t("weekday")} value={str("weekday")} onChange={(v) => set({ weekday: Number(v) })} options={weekdays()} /> : null}
            {config.every === "month" ? (
              <Field label={t("monthDay")}>
                <Input type="number" min={1} max={31} value={str("monthDay")} onChange={(e) => set({ monthDay: Math.min(31, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
              </Field>
            ) : null}
            <Field label={t("at")}>
              <Input type="time" value={str("at")} onChange={(e) => set({ at: e.target.value })} />
            </Field>
          </>
        ) : null}
      </>
    );
  }

  if (type === "condition") {
    if (!table) return needTable;
    return (
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-xs font-medium text-ink-3">{t("conditions")}</legend>
        <ConditionPicker filter={(config.filter as FilterGroup | undefined) ?? NO_FILTER} onChange={(filter) => set({ filter })} props={table.props} people={options.people} />
      </fieldset>
    );
  }

  if (type === "wait") {
    const kind = str("kind") || "duration";
    const offset = Number(config.offsetDays ?? 0);
    return (
      <>
        <Segmented label={t("waitFor")} value={kind} onChange={(k) => onChange(k === "until" ? { kind: k, offsetDays: 0, at: DEFAULT_AT } : { kind: k, amount: 1, unit: "days" })} options={[{ value: "duration", label: t("duration") }, { value: "until", label: t("until") }]} />
        {kind === "duration" ? (
          <>
            <Field label={t("amountOfTime")}>
              <Input type="number" min={1} max={1000} value={str("amount")} onChange={(e) => set({ kind, amount: e.target.value === "" ? undefined : Math.trunc(Number(e.target.value)), unit: str("unit") || "days" })} />
            </Field>
            <Select label={t("unit")} value={str("unit")} onChange={(unit) => set({ kind, unit })} options={[{ id: "minutes", name: t("minutes") }, { id: "hours", name: t("hours") }, { id: "days", name: t("daysUnit") }]} />
          </>
        ) : !table ? (
          needTable
        ) : (
          <>
            <Select label={t("column")} value={str("propId")} onChange={(propId) => set({ propId })} options={columns((p) => p.type === "date")} />
            <Select
              label={t("timing")}
              value={!offset ? "on" : offset < 0 ? "before" : "after"}
              onChange={(v) => set({ offsetDays: v === "on" ? 0 : (v === "before" ? -1 : 1) * (Math.abs(offset) || 1) })}
              options={[{ id: "on", name: t("onDay") }, { id: "before", name: t("before") }, { id: "after", name: t("after") }]}
            />
            {offset ? (
              <Field label={t("days")}>
                <Input type="number" min={1} max={365} value={Math.abs(offset)} onChange={(e) => set({ offsetDays: Math.sign(offset) * Math.min(365, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
              </Field>
            ) : null}
            <Field label={t("at")}>
              <Input type="time" value={str("at")} onChange={(e) => set({ at: e.target.value })} />
            </Field>
          </>
        )}
      </>
    );
  }

  if (type === "approval") {
    const assignee = (config.assignee as { kind: "user" | "field"; userId?: string; propId?: string } | undefined) ?? { kind: "user" as const };
    return (
      <>
        <Field label={t("title")}>
          <Input maxLength={200} value={str("title")} onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <Segmented label={t("approver")} value={assignee.kind} onChange={(kind) => set({ assignee: { kind } })} options={[{ value: "user", label: t("person") }, { value: "field", label: t("personColumn") }]} />
        {assignee.kind === "user" ? (
          <Select label={t("person")} value={assignee.userId ?? ""} onChange={(userId) => set({ assignee: { kind: "user", userId } })} options={options.people} />
        ) : !table ? (
          needTable
        ) : (
          <Select label={t("personColumn")} value={assignee.propId ?? ""} onChange={(propId) => set({ assignee: { kind: "field", propId } })} options={columns((p) => p.type === "person")} />
        )}
        <Select label={t("taskTable")} value={str("taskTableId")} onChange={(taskTableId) => set({ taskTableId })} options={options.tables.filter((x) => x.props.some((p) => p.type === "person")).map((x) => ({ id: x.id, name: x.title }))} />
      </>
    );
  }

  if (type === "update_row" || type === "create_row") {
    const target = type === "create_row" ? options.tables.find((x) => x.id === config.tableId) : table;
    const values = (config.values as Record<string, unknown> | undefined) ?? {};
    return (
      <>
        {type === "create_row" ? <Select label={t("table")} value={str("tableId")} onChange={(tableId) => set({ tableId, values: {} })} options={tables} /> : null}
        {!target ? (type === "update_row" ? needTable : null) : (
          <>
            <Template label={t("rowTitle")} value={str("title")} onChange={(title) => set({ title })} columns={table?.props ?? []} />
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-2 text-xs font-medium text-ink-3">{t("values")}</legend>
              {Object.keys(values).map((id) => {
                const column = target.props.find((p) => p.id === id);
                const remove = () => {
                  const next = { ...values };
                  delete next[id];
                  set({ values: next });
                };
                // A column deleted since the step was set up stays visible, so it can be taken out.
                if (!column)
                  return (
                    <div key={id} className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-danger-ink">{t("deletedColumn")}</span>
                      <IconButton className="max-sm:size-11" label={t("removeDeleted")} icon={<IconClose size={14} />} onClick={remove} />
                    </div>
                  );
                return (
                  <div key={id} className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="w-32 shrink-0 truncate text-sm text-ink max-sm:w-full">{column.name}</span>
                    <div className="min-w-0 flex-1">
                      <ValueField column={column} value={values[id]} people={options.people} onChange={(v) => set({ values: { ...values, [id]: v } })} />
                    </div>
                    <IconButton
                      className="max-sm:size-11"
                      label={t("removeColumn", { column: column.name })}
                      icon={<IconClose size={14} />}
                      onClick={remove}
                    />
                  </div>
                );
              })}
              <Select
                bare
                label={t("addColumn")}
                value=""
                onChange={(id) => {
                  const column = target.props.find((p) => p.id === id);
                  if (column) set({ values: { ...values, [id]: column.type === "multi_select" || column.type === "person" ? [] : column.type === "checkbox" ? true : "" } });
                }}
                options={[{ id: "", name: t("addColumn") }, ...target.props.filter((p) => FILLABLE.includes(p.type) && !(p.id in values))]}
              />
            </fieldset>
          </>
        )}
      </>
    );
  }

  if (type === "notify") {
    const recipients = { ...NOBODY, ...(config.recipients as Partial<Recipients> | undefined) };
    const channels = (config.channels as Channel[] | undefined) ?? [];
    const target = config.slackTarget as SlackTarget | null | undefined;
    const toChannel = target?.kind === "channel";
    return (
      <>
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-xs font-medium text-ink-3">{t("tell")}</legend>
          <RecipientPicker value={recipients} onChange={(r) => set({ recipients: r })} columns={columns((p) => p.type === "person")} people={options.people} client={Boolean(table)} />
        </fieldset>
        <ChipGroup label={t("by")}>
          {CHANNELS.map((c) => (
            <Chip
              key={c}
              on={channels.includes(c)}
              disabled={c === "slack" && !options.slack && !channels.includes("slack")}
              title={c === "slack" && !options.slack ? t("slackOff") : undefined}
              onClick={() => {
                const next = channels.includes(c) ? channels.filter((x) => x !== c) : CHANNELS.filter((x) => x === c || channels.includes(x));
                set({ channels: next, slackTarget: next.includes("slack") ? (target ?? { kind: "dm" }) : null });
              }}
            >
              {c === "slack" ? "Slack" : channelName(c)}
            </Chip>
          ))}
        </ChipGroup>
        {channels.includes("slack") ? (
          <>
            <Segmented label={t("slackTo")} value={toChannel ? "channel" : "dm"} onChange={(v) => set({ slackTarget: v === "dm" ? { kind: "dm" } : { kind: "channel", channelId: "" } })} options={[{ value: "dm", label: t("dm") }, { value: "channel", label: t("channel") }]} />
            {toChannel ? <Select label={t("channel")} value={target.channelId} onChange={(channelId) => set({ slackTarget: { kind: "channel", channelId } })} options={options.channels.map((c) => ({ id: c.id, name: `#${c.name}` }))} /> : null}
          </>
        ) : null}
        <Template multiline label={t("message")} value={str("message")} onChange={(message) => set({ message })} columns={table?.props ?? []} />
      </>
    );
  }

  const connector = str("connector");
  const outgoing = options.outgoing.filter((h) => !table || h.tableIds.includes(table.id));
  return (
    <>
      <Segmented label={t("sendTo")} value={connector} onChange={(c) => onChange({ connector: c })} options={[{ value: "slack", label: t("slack"), disabled: !options.slack }, { value: "webhook", label: t("outgoing") }]} />
      {!options.slack ? <p className="text-sm text-ink-3">{t("slackOff")}</p> : null}
      {connector === "slack" ? (
        <>
          <Select label={t("channel")} value={str("channelId")} onChange={(channelId) => set({ channelId })} options={options.channels.map((c) => ({ id: c.id, name: `#${c.name}` }))} />
          <Template multiline label={t("message")} value={str("message")} onChange={(message) => set({ message })} columns={table?.props ?? []} />
        </>
      ) : null}
      {connector === "webhook" ? outgoing.length ? <Select label={t("webhook")} value={str("endpointId")} onChange={(endpointId) => set({ endpointId })} options={outgoing} /> : <p className="text-sm text-ink-3">{t("noOutgoing")}</p> : null}
    </>
  );
}

/** 0 = Sunday, in the reader's words. 4 January 1970 was a Sunday. */
const weekdays = () => Array.from({ length: 7 }, (_, i) => ({ id: String(i), name: new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(1970, 0, 4 + i)) }));

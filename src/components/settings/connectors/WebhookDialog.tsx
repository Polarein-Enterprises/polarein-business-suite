"use client";

/* 7.9 AU-9 a new or existing webhook. The secret and address come back once, from onSaved. */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { WEBHOOK_EVENTS } from "@/lib/automations/connector-fields";
import { createIncomingWebhook, createOutgoingWebhook, updateIncomingWebhook, updateOutgoingWebhook, type listWebhooks } from "@/server/webhook-actions";
import type { PickerTable } from "@/server/connector-actions";
import { Button } from "@/components/ui/Button";
import { Input, selectClass } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { check, FormDialog, Pick, Text, type Once } from "./shared";

export type Webhook = Awaited<ReturnType<typeof listWebhooks>>[number];
type Field = { key: string; target: string };

export function WebhookDialog({ edit, tables, onClose, onSaved }: { edit?: Webhook; tables: PickerTable[]; onClose: () => void; onSaved: (once?: Once) => void }) {
  const t = useTranslations("connectors.ui");
  const [direction, setDirection] = useState<"out" | "in">(edit?.direction === "in" ? "in" : "out");
  const [name, setName] = useState(edit?.name ?? "");
  const [url, setUrl] = useState(edit?.url ?? "");
  const [tableIds, setTableIds] = useState<string[]>(edit?.tableIds ?? []);
  const [events, setEvents] = useState<string[]>(edit?.events ?? [...WEBHOOK_EVENTS]);
  const [tableId, setTableId] = useState(edit?.targetTableId ?? "");
  const [keyPropId, setKeyPropId] = useState(edit?.keyPropId ?? "");
  const [fields, setFields] = useState<Field[]>(() => {
    const saved = Object.entries((edit?.fieldMap ?? {}) as Record<string, string>).map(([key, target]) => ({ key, target }));
    return saved.length ? saved : [{ key: "title", target: "title" }];
  });
  const [start] = useState(() => JSON.stringify([direction, name, url, tableIds, events, tableId, keyPropId, fields]));
  const dirty = start !== JSON.stringify([direction, name, url, tableIds, events, tableId, keyPropId, fields]);
  const table = tables.find((x) => x.id === tableId);
  const targets = [{ id: "title", name: t("titleColumn") }, ...(table?.props.filter((p) => p.writable && p.type !== "title") ?? [])];
  const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const set = (i: number, patch: Partial<Field>) => setFields((f) => f.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  async function save() {
    if (direction === "out") {
      const input = { name, url, tableIds, events: events as (typeof WEBHOOK_EVENTS)[number][] };
      if (edit) await updateOutgoingWebhook(edit.id, input);
      else {
        const made = await createOutgoingWebhook(input);
        return onSaved([{ label: "secret", value: made.secret }]);
      }
    } else {
      const input = { name, tableId, keyPropId: keyPropId || null, fieldMap: Object.fromEntries(fields.filter((f) => f.key.trim() && f.target).map((f) => [f.key.trim(), f.target])) };
      if (edit) await updateIncomingWebhook(edit.id, input);
      else {
        const made = await createIncomingWebhook(input);
        return onSaved([{ label: "address", value: made.url }, { label: "secret", value: made.secret }]);
      }
    }
    onSaved();
  }

  return (
    <FormDialog title={edit ? edit.name : t("newWebhook")} dirty={dirty} saveLabel={edit ? t("save") : t("create")} onSave={save} onClose={onClose}>
      {edit ? null : <Segmented label={t("direction")} value={direction} onChange={setDirection} options={[{ value: "out" as const, label: t("outgoing") }, { value: "in" as const, label: t("incoming") }]} />}
      <Text label={t("name")} value={name} onChange={setName} />
      {tables.length === 0 ? <p className="text-sm text-ink-3">{t("noTables")}</p> : null}
      {direction === "out" ? (
        <>
          <Text label={t("url")} value={url} onChange={setUrl} type="url" placeholder="https://" />
          <fieldset className="flex max-h-48 flex-col overflow-auto">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("tables")}</legend>
            {tables.map((x) => (
              <label key={x.id} className={check}>
                <input type="checkbox" className="size-4 shrink-0 accent-(--accent)" checked={tableIds.includes(x.id)} onChange={() => setTableIds((l) => flip(l, x.id))} />
                <span className="min-w-0 truncate">{x.title}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="flex flex-col">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("events")}</legend>
            {WEBHOOK_EVENTS.map((e) => (
              <label key={e} className={check}>
                <input type="checkbox" className="size-4 shrink-0 accent-(--accent)" checked={events.includes(e)} onChange={() => setEvents((l) => flip(l, e))} />
                {t(`event.${e.replace(".", "_")}`)}
              </label>
            ))}
          </fieldset>
        </>
      ) : (
        <>
          <Pick label={t("table")} value={tableId} options={tables.map((x) => ({ id: x.id, name: x.title }))} onChange={(v) => { setTableId(v); setKeyPropId(""); setFields([{ key: "title", target: "title" }]); }} />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("fields")}</legend>
            {fields.map((f, i) => (
              <div key={i} className="flex items-center gap-2 max-sm:flex-wrap">
                <Input aria-label={t("jsonKey")} placeholder={t("jsonKey")} value={f.key} onChange={(e) => set(i, { key: e.target.value })} />
                <select aria-label={t("column")} className={selectClass} value={f.target} onChange={(e) => set(i, { target: e.target.value })}>
                  <option value="">{t("choose")}</option>
                  {targets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
                <Button type="button" variant="ghost" className="max-sm:h-11" disabled={fields.length === 1} onClick={() => setFields((l) => l.filter((_, j) => j !== i))}>{t("remove")}</Button>
              </div>
            ))}
            <Button type="button" variant="ghost" className="self-start max-sm:h-11" onClick={() => setFields((l) => [...l, { key: "", target: "" }])}>{t("addField")}</Button>
          </fieldset>
          <Pick label={t("keyColumn")} value={keyPropId} required={false} empty={t("keyNone")} options={targets.filter((o) => o.id !== "title" && fields.some((f) => f.target === o.id))} onChange={setKeyPropId} />
        </>
      )}
    </FormDialog>
  );
}

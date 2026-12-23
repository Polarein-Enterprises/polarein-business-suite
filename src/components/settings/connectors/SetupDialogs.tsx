"use client";

/* 7.9 AU-7, AU-8, AU-10, AU-11: one dialog per service that is set up here. Slack is set up at Slack. */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { DEFAULT_GROUPS, TALLY_FIELDS, TALLY_KINDS, type TallyKind } from "@/lib/automations/connector-fields";
import { saveGithubTables, type githubSettings } from "@/server/github-actions";
import { connectExotel, connectKnowlarity } from "@/server/phone-actions";
import { connectTally, updateTally, type tallySettings } from "@/server/tally-actions";
import { connectWhatsapp } from "@/server/whatsapp-actions";
import type { PickerTable } from "@/server/connector-actions";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { InfoTip } from "@/components/ui/InfoTip";
import { check, FormDialog, Pick, Text, type Once } from "./shared";

type Done = (once?: Once) => void;
type Base = { tables: PickerTable[]; onClose: () => void; onSaved: Done };
const named = (tables: PickerTable[]) => tables.map((t) => ({ id: t.id, name: t.title }));
const propsOf = (tables: PickerTable[], id: string, types: string[]) => tables.find((t) => t.id === id)?.props.filter((p) => types.includes(p.type)) ?? [];
/** Whether anything differs from how the dialog opened. */
function useDirty(value: unknown) {
  const [start] = useState(() => JSON.stringify(value));
  return start !== JSON.stringify(value);
}

export function GithubDialog({ settings, tables, onClose, onSaved }: Base & { settings: NonNullable<Awaited<ReturnType<typeof githubSettings>>> }) {
  const t = useTranslations("connectors.ui");
  const [rules, setRules] = useState(settings.tables.length ? settings.tables : [{ tableId: "", statusPropId: "", mergedValue: "" }]);
  const dirty = useDirty(rules);
  const set = (i: number, patch: Partial<(typeof rules)[number]>) => setRules((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <FormDialog title="GitHub" dirty={dirty} saveLabel={t("save")} onClose={onClose}
      onSave={async () => { await saveGithubTables({ connectionId: settings.id, tables: rules.filter((r) => r.tableId) }); onSaved(); }}>
      {tables.length === 0 ? <p className="text-sm text-ink-3">{t("noTables")}</p> : null}
      {rules.map((r, i) => {
        const status = propsOf(tables, r.tableId, ["status", "select"]);
        return (
          <fieldset key={i} className="flex flex-col gap-2 border-b border-line pb-3">
            <Pick label={t("table")} value={r.tableId} options={named(tables)} onChange={(v) => set(i, { tableId: v, statusPropId: "", mergedValue: "" })} />
            <Pick label={t("statusColumn")} value={r.statusPropId} options={status} onChange={(v) => set(i, { statusPropId: v, mergedValue: "" })} />
            <Pick label={t("mergedValue")} value={r.mergedValue} options={status.find((p) => p.id === r.statusPropId)?.options ?? []} onChange={(v) => set(i, { mergedValue: v })} />
            <Button type="button" variant="ghost" className="self-start max-sm:h-11" onClick={() => setRules((l) => l.filter((_, j) => j !== i))}>{t("remove")}</Button>
          </fieldset>
        );
      })}
      <Button type="button" variant="ghost" className="self-start max-sm:h-11" onClick={() => setRules((l) => [...l, { tableId: "", statusPropId: "", mergedValue: "" }])}>{t("add")}</Button>
    </FormDialog>
  );
}

type Target = { tableId: string; keyPropId: string; fields: Record<string, string> };
const blank: Target = { tableId: "", keyPropId: "", fields: {} };

export function TallyDialog({ settings, tables, onClose, onSaved }: Base & { settings: Awaited<ReturnType<typeof tallySettings>> }) {
  const t = useTranslations("connectors.ui");
  const config = settings.connection?.config;
  const [company, setCompany] = useState(config?.company ?? "");
  const [every, setEvery] = useState(String(config?.everyMinutes ?? 60));
  const [groups, setGroups] = useState((config?.groups ?? DEFAULT_GROUPS).join("\n"));
  const [targets, setTargets] = useState<Record<TallyKind, Target>>({ ledgers: config?.tables.ledgers ?? blank, bills: config?.tables.bills ?? blank, receipts: config?.tables.receipts ?? blank });
  const held = config?.held ?? 0;
  const [letZero, setLetZero] = useState(false);
  const dirty = useDirty([company, every, groups, targets, letZero]);
  const set = (kind: TallyKind, patch: Partial<Target>) => setTargets((x) => ({ ...x, [kind]: { ...x[kind], ...patch } }));
  async function save() {
    const chosen = Object.fromEntries(
      TALLY_KINDS.filter((k) => targets[k].tableId).map((k) => [k, { ...targets[k], fields: Object.fromEntries(Object.entries(targets[k].fields).filter(([, v]) => v)) }]),
    );
    const input = { company, everyMinutes: Number(every), groups: groups.split("\n").map((g) => g.trim()).filter(Boolean), tables: chosen };
    if (settings.connection) {
      await updateTally(settings.connection.id, { ...input, confirmHeld: letZero });
      return onSaved();
    }
    const made = await connectTally(input);
    onSaved([{ label: "serverAddress", value: made.url }, { label: "token", value: made.token }]);
  }
  return (
    <FormDialog title={t("name_tally")} dirty={dirty} saveLabel={settings.connection ? t("save") : t("connect")} onSave={save} onClose={onClose}>
      {held ? (
        <label className={check}>
          <input type="checkbox" checked={letZero} onChange={(e) => setLetZero(e.target.checked)} />
          {t("letZero", { count: held })}
        </label>
      ) : null}
      <Text label={t("company")} value={company} onChange={setCompany} />
      <Text label={t("every")} value={every} onChange={setEvery} type="number" min={15} max={1440} />
      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-1.5 text-sm font-medium text-ink-2">
          <label htmlFor="tally-groups">{t("groups")}</label>
          <InfoTip text={t("groupsTip")} />
        </span>
        <Textarea id="tally-groups" required value={groups} onChange={(e) => setGroups(e.target.value)} />
      </div>
      {tables.length === 0 ? <p className="text-sm text-ink-3">{t("noTables")}</p> : null}
      {TALLY_KINDS.map((kind) => (
        <fieldset key={kind} className="flex flex-col gap-2 border-t border-line pt-3">
          <legend className="text-md font-semibold text-ink">{t(`kind.${kind}`)}</legend>
          <Pick label={t("table")} value={targets[kind].tableId} required={false} empty={t("skip")} options={named(tables)} onChange={(v) => set(kind, { tableId: v, keyPropId: "", fields: {} })} />
          {targets[kind].tableId ? (
            <>
              <Pick label={t("keyText")} value={targets[kind].keyPropId} options={propsOf(tables, targets[kind].tableId, ["text"])} onChange={(v) => set(kind, { keyPropId: v })} />
              {Object.entries(TALLY_FIELDS[kind]).map(([field, types]) => (
                <Pick key={field} label={t(`field.${field}`)} value={targets[kind].fields[field] ?? ""} required={false} empty={t("skip")} options={propsOf(tables, targets[kind].tableId, types)}
                  onChange={(v) => set(kind, { fields: { ...targets[kind].fields, [field]: v } })} />
              ))}
            </>
          ) : null}
        </fieldset>
      ))}
    </FormDialog>
  );
}

export function PhoneDialog({ provider, tables, onClose, onSaved }: Base & { provider: "exotel" | "knowlarity" }) {
  const t = useTranslations("connectors.ui");
  const [f, setF] = useState({ tableId: "", phonePropId: "", accountSid: "", region: "singapore", apiKey: "", apiToken: "", authKey: "", announced: false });
  const dirty = useDirty(f);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  async function save() {
    const common = { tableId: f.tableId, phonePropId: f.phonePropId, announcementConfirmed: f.announced as true };
    const made = provider === "exotel"
      ? await connectExotel({ ...common, accountSid: f.accountSid, region: f.region as "singapore" | "mumbai", apiKey: f.apiKey, apiToken: f.apiToken })
      : await connectKnowlarity({ ...common, apiKey: f.apiKey, authKey: f.authKey });
    onSaved([{ label: "address", value: made.url }]);
  }
  return (
    <FormDialog title={t(`name_${provider}`)} dirty={dirty} saveLabel={t("connect")} onSave={save} onClose={onClose}>
      {provider === "exotel" ? (
        <>
          <Text label={t("accountSid")} value={f.accountSid} onChange={(v) => set({ accountSid: v })} />
          <Pick label={t("region")} value={f.region} options={[{ id: "singapore", name: t("singapore") }, { id: "mumbai", name: t("mumbai") }]} onChange={(v) => set({ region: v })} />
        </>
      ) : null}
      <Text secret label={t("apiKey")} value={f.apiKey} onChange={(v) => set({ apiKey: v })} />
      {provider === "exotel" ? <Text secret label={t("apiToken")} value={f.apiToken} onChange={(v) => set({ apiToken: v })} /> : <Text secret label={t("authKey")} value={f.authKey} onChange={(v) => set({ authKey: v })} />}
      <Pick label={t("table")} value={f.tableId} options={named(tables)} onChange={(v) => set({ tableId: v, phonePropId: "" })} />
      <Pick label={t("phoneColumn")} value={f.phonePropId} options={propsOf(tables, f.tableId, ["phone", "text"])} onChange={(v) => set({ phonePropId: v })} />
      <label className={check}>
        <Switch required checked={f.announced} onChange={(e) => set({ announced: e.target.checked })} />
        {t("announcement")}
      </label>
    </FormDialog>
  );
}

export function WhatsappDialog({ tables, onClose, onSaved }: Base) {
  const t = useTranslations("connectors.ui");
  const [f, setF] = useState({ phoneNumberId: "", accessToken: "", appSecret: "", tableId: "", phonePropId: "", optInPropId: "" });
  const dirty = useDirty(f);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  return (
    <FormDialog title={t("name_whatsapp")} dirty={dirty} saveLabel={t("connect")} onClose={onClose}
      onSave={async () => { const made = await connectWhatsapp(f); onSaved([{ label: "address", value: made.url }, { label: "verifyToken", value: made.verifyToken }]); }}>
      <Text label={t("phoneNumberId")} value={f.phoneNumberId} onChange={(v) => set({ phoneNumberId: v })} />
      <Text secret label={t("accessToken")} value={f.accessToken} onChange={(v) => set({ accessToken: v })} />
      <Text secret label={t("appSecret")} value={f.appSecret} onChange={(v) => set({ appSecret: v })} />
      <Pick label={t("table")} value={f.tableId} options={named(tables)} onChange={(v) => set({ tableId: v, phonePropId: "", optInPropId: "" })} />
      <Pick label={t("phoneColumn")} value={f.phonePropId} options={propsOf(tables, f.tableId, ["phone", "text"])} onChange={(v) => set({ phonePropId: v })} />
      <Pick label={t("optInColumn")} value={f.optInPropId} options={propsOf(tables, f.tableId, ["checkbox"])} onChange={(v) => set({ optInPropId: v })} />
    </FormDialog>
  );
}

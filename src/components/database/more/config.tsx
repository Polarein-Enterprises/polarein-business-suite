"use client";

/* Edit-property options of the "more" column types, wired into cell-registry's CONFIG. */
import { useLocale, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { CURRENCIES, currencyName } from "@/lib/number-format";
import { approvalConfig, barcodeConfig, currencyConfig, EXPIRY_CHOICES, progressConfig, RATING_ICONS, ratingConfig, slaConfig, TARGET_UNITS, verificationConfig } from "@/lib/props/more";
import type { PropType } from "@/lib/props/types";
import { cx } from "@/components/ui/cx";
import { Check, control, NumInput, Row, Select, type ConfigEditorProps } from "../cell-registry";

const dateCols = (props: ConfigEditorProps["props"]) => (props ?? []).filter((p) => p.type === "date" || p.type === "created_time");

/** Splits a duration in minutes into the largest whole unit for the editor. */
function unitOf(min: number): keyof typeof TARGET_UNITS {
  return min % 1440 === 0 ? "days" : min % 60 === 0 ? "hours" : "minutes";
}

export const MORE_CONFIG: Partial<Record<PropType, (p: ConfigEditorProps) => ReactNode>> = {
  rating: function RatingConfig({ config, set }) {
    const t = useTranslations("database.moreConfig");
    const c = ratingConfig(config);
    return (
      <>
        <Row label={t("icon")}>{(id) => <Select id={id} value={c.icon} onChange={(icon) => set({ ...config, rating: { ...c, icon } })} options={RATING_ICONS.map((i): [(typeof RATING_ICONS)[number], string] => [i, t(`icons.${i}`)])} />}</Row>
        <Row label={t("outOf")}>{(id) => <Select id={id} value={String(c.max)} onChange={(max) => set({ ...config, rating: { ...c, max: Number(max) } })} options={Array.from({ length: 10 }, (_, i): [string, string] => [String(i + 1), String(i + 1)])} />}</Row>
      </>
    );
  },
  progress: function ProgressConfig({ prop, config, set, props = [] }) {
    const t = useTranslations("database.moreConfig");
    const tf = useTranslations("database.format");
    const c = progressConfig(config);
    const sources = props.filter((p) => p.id !== prop.id && (p.type === "rollup" || p.type === "formula" || p.type === "number" || p.type === "checkbox"));
    return (
      <>
        <Row label={t("showAs")}>{(id) => <Select id={id} value={c.display} onChange={(display) => set({ ...config, progress: { ...c, display } })} options={[["bar", tf("bar")], ["ring", tf("ring")]]} />}</Row>
        <Row label={t("valueFrom")}>
          {(id) => <Select id={id} value={c.source ?? ""} onChange={(source) => set({ ...config, progress: { display: c.display, ...(source ? { source } : {}) } })} options={[["", t("typedByHand")], ...sources.map((p): [string, string] => [p.id, p.name])]} />}
        </Row>
        <p className="text-sm text-ink-3">{c.source ? t("progressFromColumn") : t("progressHelp")}</p>
      </>
    );
  },
  currency: function CurrencyConfig({ config, set }) {
    const language = useLocale();
    const t = useTranslations("database.moreConfig");
    const tf = useTranslations("database.format");
    const c = currencyConfig(config);
    const put = (patch: Partial<typeof c>) => set({ ...config, currency: { ...c, ...patch } });
    return (
      <>
        <Row label={t("currency")}>{(id) => <Select id={id} value={c.code} onChange={(code) => put({ code })} options={CURRENCIES.map((x): [string, string] => [x, `${x} · ${currencyName(x, language)}`])} />}</Row>
        <div className="pl-[132px]">
          <Check label={t("perCell")} checked={c.perCell} onChange={(perCell) => put({ perCell })} />
        </div>
        <Row label={t("decimals")}>{(id) => <Select id={id} value={c.decimals === null || c.decimals === undefined ? "auto" : String(c.decimals)} onChange={(d) => put({ decimals: d === "auto" ? null : Number(d) })} options={[["auto", tf("auto")], ...[0, 1, 2, 3, 4].map((n): [string, string] => [String(n), String(n)])]} />}</Row>
        <Row label={t("grouping")}>{(id) => <Select id={id} value={c.grouping ?? "indian"} onChange={(grouping) => put({ grouping })} options={[["indian", tf("indian")], ["international", tf("international")], ["none", tf("none")]]} />}</Row>
        {c.perCell ? <p className="text-sm text-ink-3">{t("footerPerCurrency")}</p> : null}
      </>
    );
  },
  time: function TimeConfig({ config, set }) {
    const t = useTranslations("database.moreConfig");
    const tf = useTranslations("database.format");
    return <Row label={t("timeFormat")}>{(id) => <Select id={id} value={config.time?.hour12 === false ? "24" : "12"} onChange={(v) => set({ ...config, time: { hour12: v === "12" } })} options={[["12", tf("time12")], ["24", tf("time24")]]} />}</Row>;
  },
  barcode: function BarcodeConfig({ config, set }) {
    const t = useTranslations("database.moreConfig");
    return <Row label={t("drawAs")}>{(id) => <Select id={id} value={barcodeConfig(config).format} onChange={(format) => set({ ...config, barcode: { format } })} options={[["qr", t("qr")], ["code39", t("code39")]]} />}</Row>;
  },
  verification: function VerificationConfig({ config, set }) {
    const t = useTranslations("database.moreConfig");
    const c = verificationConfig(config);
    return (
      <Row label={t("lasts")}>
        {(id) => <Select id={id} value={String(c.expiryDays ?? "")} onChange={(v) => set({ ...config, verification: { expiryDays: v ? Number(v) : null } })} options={[["", t("untilRemoved")], ...EXPIRY_CHOICES.map((d): [string, string] => [String(d), t("days", { count: d })])]} />}
      </Row>
    );
  },
  approval: function ApprovalConfig({ config, set, people = [] }) {
    const t = useTranslations("database.moreConfig");
    const c = approvalConfig(config);
    const toggle = (id: string) => set({ ...config, approval: { approvers: c.approvers.includes(id) ? c.approvers.filter((x) => x !== id) : [...c.approvers, id] } });
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-ink-3">{t("approvers")}</span>
        <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-sm border border-line-input p-2">
          {people.length ? people.map((p) => <Check key={p.id} label={p.name} checked={c.approvers.includes(p.id)} onChange={() => toggle(p.id)} />) : <span className="text-sm text-ink-3">{t("noPeople")}</span>}
        </div>
      </div>
    );
  },
  sla: function SlaConfig({ config, set, props }) {
    const t = useTranslations("database.moreConfig");
    const c = slaConfig(config);
    const [unit, setUnit] = useState(() => unitOf(c.targetMinutes)); // stays as picked while the editor is open (24 hours doesn't turn into 1 day)
    const put = (patch: Partial<typeof c>) => set({ ...config, sla: { ...c, ...patch } });
    return (
      <>
        <Row label={t("countsFrom")}>{(id) => <Select id={id} value={c.from} onChange={(from) => put({ from })} options={[["created", t("rowCreated")], ...dateCols(props).filter((p) => p.type === "date").map((p): [string, string] => [p.id, p.name])]} />}</Row>
        <Row label={t("target")}>
          {(id) => (
            <span className="flex gap-2">
              <NumInput id={id} min={1} value={c.targetMinutes / TARGET_UNITS[unit]} onValue={(n) => put({ targetMinutes: n * TARGET_UNITS[unit] })} ok={(n) => Number.isInteger(n) && n >= 1 && n <= 5_256_000} className={cx(control, "num")} />
              <select aria-label={t("unit")} value={unit} onChange={(e) => (setUnit(e.target.value as keyof typeof TARGET_UNITS), put({ targetMinutes: (c.targetMinutes / TARGET_UNITS[unit]) * TARGET_UNITS[e.target.value as keyof typeof TARGET_UNITS] }))} className={control}>
                <option value="minutes">{t("units.minutes")}</option>
                <option value="hours">{t("units.hours")}</option>
                <option value="days">{t("units.days")}</option>
              </select>
            </span>
          )}
        </Row>
        <Row label={t("atRisk")}>{(id) => <span className="flex items-center gap-2"><NumInput id={id} min={1} max={99} value={c.riskPct} onValue={(riskPct) => put({ riskPct })} ok={(n) => Number.isInteger(n) && n >= 1 && n <= 99} className={cx(control, "num max-w-24")} /><span className="text-sm text-ink-3">{t("ofTarget")}</span></span>}</Row>
        <p className="text-sm text-ink-3">{t("slaHelp")}</p>
      </>
    );
  },
  status_history: function StatusHistoryConfig({ config, set, props = [] }) {
    const t = useTranslations("database.moreConfig");
    const sts = props.filter((p) => p.type === "status");
    return sts.length ? (
      <Row label={t("statusColumn")}>{(id) => <Select id={id} value={config.statusHistory?.statusPropId ?? sts[0].id} onChange={(statusPropId) => set({ ...config, statusHistory: { statusPropId } })} options={sts.map((p): [string, string] => [p.id, p.name])} />}</Row>
    ) : (
      <p className="text-sm text-ink-3">{t("addStatus")}</p>
    );
  },
};

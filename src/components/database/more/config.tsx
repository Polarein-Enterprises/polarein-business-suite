"use client";

/* Edit-property options of the "more" column types, wired into cell-registry's CONFIG. */
import type { ReactNode } from "react";
import { CURRENCIES, currencyName } from "@/lib/number-format";
import { approvalConfig, barcodeConfig, currencyConfig, EXPIRY_CHOICES, progressConfig, RATING_ICONS, ratingConfig, slaConfig, TARGET_UNITS, verificationConfig } from "@/lib/props/more";
import type { PropType } from "@/lib/props/types";
import { cx } from "@/components/ui/cx";
import { Check, control, Row, Select, type ConfigEditorProps } from "../cell-registry";

const num = (v: string, min: number, max: number, or: number) => Math.max(min, Math.min(max, Math.round(Number(v)) || or));
const dateCols = (props: ConfigEditorProps["props"]) => (props ?? []).filter((p) => p.type === "date" || p.type === "created_time");

/** Splits a duration in minutes into the largest whole unit for the editor. */
function unitOf(min: number): keyof typeof TARGET_UNITS {
  return min % 1440 === 0 ? "days" : min % 60 === 0 ? "hours" : "minutes";
}

export const MORE_CONFIG: Partial<Record<PropType, (p: ConfigEditorProps) => ReactNode>> = {
  rating: ({ config, set }) => {
    const c = ratingConfig(config);
    return (
      <>
        <Row label="Icon">{(id) => <Select id={id} value={c.icon} onChange={(icon) => set({ ...config, rating: { ...c, icon } })} options={RATING_ICONS.map((i): [(typeof RATING_ICONS)[number], string] => [i, { star: "Stars", heart: "Hearts", flag: "Flags" }[i]])} />}</Row>
        <Row label="Out of">{(id) => <Select id={id} value={String(c.max)} onChange={(max) => set({ ...config, rating: { ...c, max: Number(max) } })} options={Array.from({ length: 10 }, (_, i): [string, string] => [String(i + 1), String(i + 1)])} />}</Row>
      </>
    );
  },
  progress: ({ prop, config, set, props = [] }) => {
    const c = progressConfig(config);
    const sources = props.filter((p) => p.id !== prop.id && (p.type === "rollup" || p.type === "formula" || p.type === "number" || p.type === "checkbox"));
    return (
      <>
        <Row label="Show as">{(id) => <Select id={id} value={c.display} onChange={(display) => set({ ...config, progress: { ...c, display } })} options={[["bar", "Bar"], ["ring", "Ring"]]} />}</Row>
        <Row label="Value from">
          {(id) => <Select id={id} value={c.source ?? ""} onChange={(source) => set({ ...config, progress: { display: c.display, ...(source ? { source } : {}) } })} options={[["", "Typed in by hand"], ...sources.map((p): [string, string] => [p.id, p.name])]} />}
        </Row>
        <p className="text-sm text-ink-3">{c.source ? "Shows the other column as a percentage from 0 to 100 (a Checkbox is 0 or 100; a rollup of Percent checked fits)." : "Type a percentage, or pick a Rollup (for example Percent checked over a Status or Checkbox) to fill it in."}</p>
      </>
    );
  },
  currency: ({ config, set }) => {
    const c = currencyConfig(config);
    const put = (patch: Partial<typeof c>) => set({ ...config, currency: { ...c, ...patch } });
    return (
      <>
        <Row label="Currency">{(id) => <Select id={id} value={c.code} onChange={(code) => put({ code })} options={CURRENCIES.map((x): [string, string] => [x, `${x} · ${currencyName(x)}`])} />}</Row>
        <div className="pl-[132px]">
          <Check label="Choose the currency for each cell" checked={c.perCell} onChange={(perCell) => put({ perCell })} />
        </div>
        <Row label="Decimals">{(id) => <Select id={id} value={c.decimals === null || c.decimals === undefined ? "auto" : String(c.decimals)} onChange={(d) => put({ decimals: d === "auto" ? null : Number(d) })} options={[["auto", "Auto"], ...[0, 1, 2, 3, 4].map((n): [string, string] => [String(n), String(n)])]} />}</Row>
        <Row label="Grouping">{(id) => <Select id={id} value={c.grouping ?? "indian"} onChange={(grouping) => put({ grouping })} options={[["indian", "Indian (12,34,567)"], ["international", "International (1,234,567)"], ["none", "None"]]} />}</Row>
        {c.perCell ? <p className="text-sm text-ink-3">The footer total is shown per currency, for example ₹1,200 · $50.</p> : null}
      </>
    );
  },
  time: ({ config, set }) => <Row label="Time format">{(id) => <Select id={id} value={config.time?.hour12 === false ? "24" : "12"} onChange={(v) => set({ ...config, time: { hour12: v === "12" } })} options={[["12", "12 hour (9:30 PM)"], ["24", "24 hour (21:30)"]]} />}</Row>,
  barcode: ({ config, set }) => <Row label="Draw as">{(id) => <Select id={id} value={barcodeConfig(config).format} onChange={(format) => set({ ...config, barcode: { format } })} options={[["qr", "QR code"], ["code39", "Barcode (Code 39)"]]} />}</Row>,
  verification: ({ config, set }) => {
    const c = verificationConfig(config);
    return (
      <Row label="Verification lasts">
        {(id) => <Select id={id} value={String(c.expiryDays ?? "")} onChange={(v) => set({ ...config, verification: { expiryDays: v ? Number(v) : null } })} options={[["", "Until removed"], ...EXPIRY_CHOICES.map((d): [string, string] => [String(d), `${d} days`])]} />}
      </Row>
    );
  },
  approval: ({ config, set, people = [] }) => {
    const c = approvalConfig(config);
    const toggle = (id: string) => set({ ...config, approval: { approvers: c.approvers.includes(id) ? c.approvers.filter((x) => x !== id) : [...c.approvers, id] } });
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-ink-3">Approvers (only these people can decide)</span>
        <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-sm border border-line-input p-2">
          {people.length ? people.map((p) => <Check key={p.id} label={p.name} checked={c.approvers.includes(p.id)} onChange={() => toggle(p.id)} />) : <span className="text-sm text-ink-3">No people to choose from.</span>}
        </div>
      </div>
    );
  },
  sla: ({ config, set, props }) => {
    const c = slaConfig(config);
    const unit = unitOf(c.targetMinutes);
    const put = (patch: Partial<typeof c>) => set({ ...config, sla: { ...c, ...patch } });
    return (
      <>
        <Row label="Counts from">{(id) => <Select id={id} value={c.from} onChange={(from) => put({ from })} options={[["created", "When the row was created"], ...dateCols(props).filter((p) => p.type === "date").map((p): [string, string] => [p.id, p.name])]} />}</Row>
        <Row label="Target">
          {(id) => (
            <span className="flex gap-2">
              <input id={id} type="number" min={1} value={c.targetMinutes / TARGET_UNITS[unit]} onChange={(e) => put({ targetMinutes: num(e.target.value, 1, 5_256_000, 1) * TARGET_UNITS[unit] })} className={cx(control, "num")} />
              <select aria-label="Unit" value={unit} onChange={(e) => put({ targetMinutes: (c.targetMinutes / TARGET_UNITS[unit]) * TARGET_UNITS[e.target.value as keyof typeof TARGET_UNITS] })} className={control}>
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
                <option value="days">days</option>
              </select>
            </span>
          )}
        </Row>
        <Row label="At risk from">{(id) => <span className="flex items-center gap-2"><input id={id} type="number" min={1} max={99} value={c.riskPct} onChange={(e) => put({ riskPct: num(e.target.value, 1, 99, 80) })} className={cx(control, "num max-w-24")} /><span className="text-sm text-ink-3">% of the target</span></span>}</Row>
        <p className="text-sm text-ink-3">On track below the at-risk point, At risk until the target, Breached after it.</p>
      </>
    );
  },
  status_history: ({ config, set, props = [] }) => {
    const sts = props.filter((p) => p.type === "status");
    return sts.length ? (
      <Row label="Status column">{(id) => <Select id={id} value={config.statusHistory?.statusPropId ?? sts[0].id} onChange={(statusPropId) => set({ ...config, statusHistory: { statusPropId } })} options={sts.map((p): [string, string] => [p.id, p.name])} />}</Row>
    ) : (
      <p className="text-sm text-ink-3">Add a Status column to this table first.</p>
    );
  },
};

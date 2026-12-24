"use client";

/*
 * The list's filters, all visible (HANDOFF rule 9, no fold): All / Mine, Teamspace, Context, Platform logos, Type,
 * Person, Status, Project or client, From, To, Clear. A filter that is on is tinted and shows its value; one that is off
 * shows its name only (its menu starts with Any), so the row fits one line at 1440. One scrolling row on phones, faded at the cut.
 */
import { Segmented } from "@/components/ui/Segmented";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { DateField } from "@/components/ui/DatePicker";
import { IconCalendar, IconChevronDown, IconClose } from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { PLATFORM_IDS, PLATFORM_LABEL } from "@/lib/integrations";
import { PagePicker } from "../start/PagePicker";
import type { MeetingFormContext } from "../start/StartDialog";
import type { ListFilter } from "./MeetingsHome";

const STATUSES = ["scheduled", "recording", "paused", "processing", "ready", "failed", "cancelled"];
const CONTEXTS = ["teamspace", "page", "client", "personal"];

const chip = "relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-sm border px-2 text-sm transition-colors focus-within:outline-2 focus-within:outline-(--accent-mark) pointer-coarse:h-11";
const idle = "border-line-input text-ink-2 hover:bg-hover";
const on = "border-transparent bg-accent-soft text-accent-text";

function SelectChip({ label, value, onChange, options, any }: { label: string; value: string | undefined; onChange: (v: string) => void; options: [string, string][]; any: string }) {
  const shown = options.find(([v]) => v === value)?.[1];
  return (
    <label className={cx(chip, value ? on : idle)}>
      <span className="font-medium">{label}</span>
      {shown ? <span className="max-w-40 truncate">{shown}</span> : null}
      <IconChevronDown size={14} aria-hidden className="shrink-0" />
      <select aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0">
        <option value="">{any}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

/* PBS's own date picker in a chip: "From 📅" when empty, "From 21 Dec 2026" when set (the URL param stays YYYY-MM-DD). */
function DateChip({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  const loc = useUserLocale();
  return (
    <DateField label={label} value={value ?? null} onChange={(v) => onChange(v?.slice(0, 10) ?? "")} className={cx(chip, value ? on : idle)}>
      <span className="font-medium">{label}</span>
      {value ? <span className="num">{formatDate(value, loc, { locale: "en-GB", timeZone: "UTC" })}</span> : null}
      <IconCalendar size={14} aria-hidden className="shrink-0" />
    </DateField>
  );
}

export function FilterBar({ filter, setFilter, clear, filtered, ctx, meId, pageTitle, pending }: { filter: ListFilter; setFilter: (p: Partial<ListFilter> & { pageTitle?: string | null }) => void; clear: () => void; filtered: boolean; ctx: MeetingFormContext; meId: string; pageTitle: string | null; pending: boolean }) {
  const t = useTranslations("meetings.filters");
  return (
    <div role="group" aria-label={t("label")} className={cx("flex items-center gap-1.5 transition-opacity pbs-scroll-fade max-sm:-mx-(--main-px) max-sm:overflow-x-auto max-sm:px-(--main-px) max-sm:py-0.5 sm:flex-wrap", pending && "opacity-60")}>
      <Segmented label={t("whose")} value={filter.mine ? "mine" : "all"} onChange={(v) => setFilter({ mine: v === "mine" || undefined })} options={[{ value: "all", label: t("all") }, { value: "mine", label: t("mine") }]} className="h-8 shrink-0 items-center rounded-full p-0.5 pointer-coarse:h-11 [&>button]:h-7 [&>button]:rounded-full pointer-coarse:[&>button]:h-10" />
      {ctx.teamspaces.length ? <SelectChip label={t("teamspace")} any={t("any")} value={filter.teamspaceId} onChange={(v) => setFilter({ teamspaceId: v || undefined })} options={ctx.teamspaces.map((s) => [s.id, s.name])} /> : null}
      <SelectChip label={t("context")} any={t("any")} value={filter.contextType} onChange={(v) => setFilter({ contextType: (v || undefined) as ListFilter["contextType"] })} options={CONTEXTS.map((c) => [c, t(`contextOption.${c}`)])} />
      <div role="group" aria-label={t("videoPlatform")} className={cx(chip, filter.platform ? on : idle, "gap-2")}>
        <span className="font-medium">{t("platform")}</span>
        {PLATFORM_IDS.map((p) => (
          <Tooltip key={p} content={p === "other" ? t("otherLink") : PLATFORM_LABEL[p]}>
            <button type="button" aria-pressed={filter.platform === p} aria-label={p === "other" ? t("otherLink") : PLATFORM_LABEL[p]} onClick={() => setFilter({ platform: filter.platform === p ? undefined : p })} className={cx("grid h-6 min-w-6 place-items-center rounded-xs px-0.5 focus-visible:outline-2 focus-visible:outline-(--accent-mark)", filter.platform === p ? "bg-canvas ring-2 ring-(--accent-mark)" : "opacity-80 hover:opacity-100")}>
              <ServiceLogo id={SERVICE_FOR[p]} size={16} decorative />
            </button>
          </Tooltip>
        ))}
      </div>
      <SelectChip label={t("type")} any={t("any")} value={filter.templateId} onChange={(v) => setFilter({ templateId: v || undefined })} options={ctx.templates.map((x) => [x.id, x.name])} />
      <SelectChip label={t("person")} any={t("anyone")} value={filter.personId} onChange={(v) => setFilter({ personId: v || undefined })} options={ctx.people.map((p) => [p.id, p.id === meId ? t("you", { name: p.name }) : p.name])} />
      <SelectChip label={t("status")} any={t("any")} value={filter.status} onChange={(v) => setFilter({ status: (v || undefined) as ListFilter["status"] })} options={STATUSES.map((s) => [s, t(`statusOption.${s}`)])} />
      <span className={cx(chip, "px-0", filter.linkedPageId ? on : idle)} aria-label={t("projectFilter")}>
        <span className="pl-2 font-medium">{t("project")}</span>
        <PagePicker value={filter.linkedPageId ? { id: filter.linkedPageId, title: pageTitle ?? t("linkedPage") } : null} onChange={(p) => setFilter({ linkedPageId: p?.id, pageTitle: p?.title ?? null })} placeholder={t("any")} quiet className="h-7 bg-transparent! px-1.5 hover:bg-transparent" />
      </span>
      <DateChip label={t("from")} value={filter.from} onChange={(v) => setFilter({ from: v || undefined, ...(v && filter.to && v > filter.to ? { to: undefined } : {}) })} />
      <DateChip label={t("to")} value={filter.to} onChange={(v) => setFilter({ to: v || undefined, ...(v && filter.from && v < filter.from ? { from: undefined } : {}) })} />
      {filtered ? <Button size="sm" variant="ghost" icon={<IconClose size={12} />} onClick={clear} className="h-8 shrink-0 pointer-coarse:h-11">{t("clear")}</Button> : null}
    </div>
  );
}

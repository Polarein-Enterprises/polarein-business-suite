"use client";

/*
 * The list's filters, all visible (HANDOFF rule 9, no fold): All / Mine, Teamspace, Context, Platform logos, Type,
 * Person, Status, Project or client, From, To, Clear. A filter that is on is tinted. One scrolling row on phones.
 */
import { Segmented } from "@/components/ui/Segmented";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { DateField } from "@/components/ui/DatePicker";
import { IconCalendar, IconChevronDown, IconClose } from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { PLATFORM_IDS, PLATFORM_LABEL } from "@/lib/integrations";
import { PagePicker } from "../start/PagePicker";
import type { MeetingFormContext } from "../start/StartDialog";
import type { ListFilter } from "./MeetingsHome";

const STATUS_OPTIONS: [string, string][] = [["scheduled", "Scheduled"], ["recording", "Live"], ["paused", "Paused"], ["processing", "Processing"], ["ready", "Ended"], ["failed", "Failed"], ["cancelled", "Cancelled"]];
const CONTEXT_OPTIONS: [string, string][] = [["teamspace", "Teamspace"], ["page", "Page or row"], ["client", "Client"], ["personal", "Personal"]];

const chip = "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-sm transition-colors focus-within:outline-2 focus-within:outline-(--accent-mark) pointer-coarse:h-11";
const idle = "border-line-input text-ink-2 hover:bg-hover";
const on = "border-transparent bg-accent-soft text-accent-text";

function SelectChip({ label, value, onChange, options, any }: { label: string; value: string | undefined; onChange: (v: string) => void; options: [string, string][]; any: string }) {
  const shown = options.find(([v]) => v === value)?.[1];
  return (
    <label className={cx(chip, value ? on : idle)}>
      <span className="font-medium">{label}</span>
      <span className={value ? "" : "text-ink-3"}>{shown ?? any}</span>
      <IconChevronDown size={14} aria-hidden className="shrink-0" />
      <select aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0">
        <option value="">{any}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

/* PBS's own date picker in a chip: "From 📅" when empty, "From 21 Dec 2026" when set (the URL param stays YYYY-MM-DD). */
const SHORT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
function DateChip({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  return (
    <DateField label={label} value={value ?? null} onChange={(v) => onChange(v?.slice(0, 10) ?? "")} className={cx(chip, value ? on : idle)}>
      <span className="font-medium">{label}</span>
      {value ? <span className="num">{SHORT.format(new Date(`${value}T00:00:00Z`))}</span> : null}
      <IconCalendar size={14} aria-hidden className="shrink-0" />
    </DateField>
  );
}

export function FilterBar({ filter, setFilter, clear, filtered, ctx, meId, pageTitle, pending }: { filter: ListFilter; setFilter: (p: Partial<ListFilter> & { pageTitle?: string | null }) => void; clear: () => void; filtered: boolean; ctx: MeetingFormContext; meId: string; pageTitle: string | null; pending: boolean }) {
  return (
    <div role="group" aria-label="Filters" className={cx("-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 transition-opacity sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0", pending && "opacity-60")}>
      <Segmented label="Whose meetings" value={filter.mine ? "mine" : "all"} onChange={(v) => setFilter({ mine: v === "mine" || undefined })} options={[{ value: "all", label: "All" }, { value: "mine", label: "Mine" }]} className="h-9 shrink-0 items-center rounded-full p-0.5 [&>button]:h-8 [&>button]:rounded-full" />
      {ctx.teamspaces.length ? <SelectChip label="Teamspace" any="Any" value={filter.teamspaceId} onChange={(v) => setFilter({ teamspaceId: v || undefined })} options={ctx.teamspaces.map((t) => [t.id, t.name])} /> : null}
      <SelectChip label="Context" any="Any" value={filter.contextType} onChange={(v) => setFilter({ contextType: (v || undefined) as ListFilter["contextType"] })} options={CONTEXT_OPTIONS} />
      <div role="group" aria-label="Video platform" className={cx(chip, filter.platform ? on : idle, "gap-2")}>
        <span className="font-medium">Platform</span>
        {PLATFORM_IDS.map((p) => (
          <Tooltip key={p} content={PLATFORM_LABEL[p]}>
            <button type="button" aria-pressed={filter.platform === p} aria-label={PLATFORM_LABEL[p]} onClick={() => setFilter({ platform: filter.platform === p ? undefined : p })} className={cx("grid h-6 min-w-6 place-items-center rounded-xs px-0.5 focus-visible:outline-2 focus-visible:outline-(--accent-mark)", filter.platform === p ? "bg-canvas ring-2 ring-(--accent-mark)" : "opacity-80 hover:opacity-100")}>
              <ServiceLogo id={SERVICE_FOR[p]} size={16} decorative />
            </button>
          </Tooltip>
        ))}
      </div>
      <SelectChip label="Type" any="Any" value={filter.templateId} onChange={(v) => setFilter({ templateId: v || undefined })} options={ctx.templates.map((t) => [t.id, t.name])} />
      <SelectChip label="Person" any="Anyone" value={filter.personId} onChange={(v) => setFilter({ personId: v || undefined })} options={ctx.people.map((p) => [p.id, p.id === meId ? `${p.name} (you)` : p.name])} />
      <SelectChip label="Status" any="Any" value={filter.status} onChange={(v) => setFilter({ status: (v || undefined) as ListFilter["status"] })} options={STATUS_OPTIONS} />
      <span className={cx(chip, "px-0", filter.linkedPageId ? on : idle)} aria-label="Project or client filter">
        <span className="pl-2.5 font-medium">Project</span>
        <PagePicker value={filter.linkedPageId ? { id: filter.linkedPageId, title: pageTitle ?? "Linked page" } : null} onChange={(p) => setFilter({ linkedPageId: p?.id, pageTitle: p?.title ?? null })} placeholder="Any" className="h-7 bg-transparent! px-1.5 hover:bg-transparent" />
      </span>
      <DateChip label="From" value={filter.from} onChange={(v) => setFilter({ from: v || undefined, ...(v && filter.to && v > filter.to ? { to: undefined } : {}) })} />
      <DateChip label="To" value={filter.to} onChange={(v) => setFilter({ to: v || undefined, ...(v && filter.from && v < filter.from ? { from: undefined } : {}) })} />
      {filtered ? <Button size="md" variant="ghost" icon={<IconClose size={12} />} onClick={clear} className="shrink-0 pointer-coarse:h-11">Clear</Button> : null}
    </div>
  );
}

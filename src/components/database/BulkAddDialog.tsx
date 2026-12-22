"use client";

/*
 * "Add people…" (workspace-plan §2.2): one row per person, or per person and month, in any table with a person
 * column. Source: a teamspace, the whole workspace, or chosen people. The summary line is a dry run of the
 * same server action, so it counts exactly what Add will do.
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { addRowsFromPeople, bulkAddOptions, type BulkAddInput } from "@/server/database-actions";
import { Button } from "@/components/ui/Button";
import { IconChevronDown, IconPlus, IconUsers } from "@/components/ui/icons";
import { itemClass, menuClass } from "./AddMenu";
import { RowTemplateItems } from "./RowTemplates";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { pick } from "@/components/meetings/start/select";
import { rankPeople } from "@/lib/people-search";

type Options = Awaited<ReturnType<typeof bulkAddOptions>>;
type Summary = { people: number; months: number; added: number; skipped: number };

const thisMonth = () => new Date().toISOString().slice(0, 7);
/** Every "YYYY-MM" from `from` to `to`, inclusive (at most 36). */
export function monthRange(from: string, to: string): string[] {
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || to < from) return [];
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  while (out.length < 37) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push(key);
    if (key === to) break;
    m === 12 ? ((m = 1), y++) : m++;
  }
  return out;
}


export function BulkAddDialog({ databaseId, open, onClose, onAdded }: { databaseId: string; open: boolean; onClose: () => void; onAdded?: () => void }) {
  const [opts, setOpts] = useState<Options | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<"teamspace" | "workspace" | "people">("teamspace");
  const [teamspaceId, setTeamspaceId] = useState("");
  const [userIds, setUserIds] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [anchor, setAnchor] = useState<string | null>(null);
  const [personPropId, setPersonPropId] = useState("");
  const [perMonth, setPerMonth] = useState(false);
  const [monthPropId, setMonthPropId] = useState("");
  const [from, setFrom] = useState(thisMonth);
  const [to, setTo] = useState(thisMonth);
  const [copy, setCopy] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [pending, start] = useTransition();
  const tr = useTranslations("database.bulkAdd");

  useEffect(() => {
    if (!open) return;
    void bulkAddOptions(databaseId).then((o) => {
      setOpts(o);
      setTeamspaceId(o.teamspaces[0]?.id ?? "");
      if (!o.teamspaces.length) setSource("workspace");
      setUserIds(o.people.map((p) => p.id));
      setPersonPropId(o.personProps[0]?.id ?? "");
      const month = o.dateProps.find((p) => /month/i.test(p.name)) ?? o.dateProps[0];
      setMonthPropId(month?.id ?? "");
      setPerMonth(Boolean(month));
    });
  }, [open, databaseId]);

  const months = useMemo(() => (perMonth ? monthRange(from, to) : []), [perMonth, from, to]);
  const input = useMemo((): BulkAddInput | null => {
    if (!personPropId || (perMonth && (!monthPropId || !months.length))) return null;
    const src = source === "teamspace" ? (teamspaceId ? { kind: "teamspace" as const, teamspaceId } : null) : source === "people" ? (userIds.length ? { kind: "people" as const, userIds } : null) : { kind: "workspace" as const };
    if (!src) return null;
    return { personPropId, source: src, months: perMonth ? months : undefined, monthPropId: perMonth ? monthPropId : null, copyFromPrevious: copy, skipExisting: true };
  }, [personPropId, perMonth, monthPropId, months, source, teamspaceId, userIds, copy]);

  // Live summary: a dry run, debounced.
  useEffect(() => {
    setSummary(null);
    setError(null);
    if (!open || !input) return;
    let live = true;
    const t = setTimeout(async () => {
      const r = await addRowsFromPeople(databaseId, { ...input, dryRun: true });
      if (!live) return;
      if (r.ok) setSummary(r.data);
      else setError(r.error);
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, input, databaseId]);

  const add = () =>
    input &&
    start(async () => {
      const r = await addRowsFromPeople(databaseId, input);
      if (!r.ok) return setError(r.error);
      onAdded?.();
      onClose();
    });

  const shownPeople = rankPeople(opts?.people ?? [], q, (p) => [p.name]);
  const noPersonProp = opts && !opts.personProps.length;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={tr("title")}
      description={tr("description")}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">{tr("cancel")}</Button>
          </DialogClose>
          <Button variant="primary" onClick={add} disabled={pending || !input || !summary?.added}>
            {summary?.added ? tr("add", { rows: tr("rows", { count: summary.added }) }) : tr("addRows")}
          </Button>
        </>
      }
    >
      {!opts ? (
        <p className="text-sm text-ink-3">{tr("loading")}</p>
      ) : noPersonProp ? (
        <p className="text-base text-ink-2">{tr("noPersonColumn")}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium text-ink">{tr("from")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-base text-ink-2">
              {opts.teamspaces.length ? (
                <label className="flex items-center gap-2">
                  <input type="radio" name="bulk-source" checked={source === "teamspace"} onChange={() => setSource("teamspace")} className="accent-(--accent)" /> {tr("teamspaceSource")}
                </label>
              ) : null}
              <label className="flex items-center gap-2">
                <input type="radio" name="bulk-source" checked={source === "workspace"} onChange={() => setSource("workspace")} className="accent-(--accent)" /> {tr("workspaceSource")}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="bulk-source" checked={source === "people"} onChange={() => setSource("people")} className="accent-(--accent)" /> {tr("chosenSource")}
              </label>
            </div>
            {source === "teamspace" ? (
              <select aria-label={tr("teamspace")} value={teamspaceId} onChange={(e) => setTeamspaceId(e.target.value)} className={selectClass}>
                {opts.teamspaces.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({tr("members", { count: t.members })})
                  </option>
                ))}
              </select>
            ) : null}
            {source === "people" ? (
              <div className="flex flex-col gap-1.5">
                <input type="search" aria-label={tr("searchPeople")} placeholder={tr("searchPeople")} value={q} onChange={(e) => setQ(e.target.value)} className={fieldClass} />
                <div className="flex max-h-48 flex-col overflow-y-auto rounded-sm border border-line-input bg-field p-1">
                  <label className="mb-1 flex min-h-8 items-center gap-2 rounded-sm border-b border-line px-2 text-sm text-ink-3 hover:bg-hover">
                    <input
                      type="checkbox"
                      checked={userIds.length === opts.people.length}
                      onChange={(e) => setUserIds(e.target.checked ? opts.people.map((p) => p.id) : [])}
                      className="size-4 accent-(--accent)"
                    />
                    {tr("everyone", { count: opts.people.length })}
                  </label>
                  {shownPeople.map((p) => (
                    <label key={p.id} className="flex min-h-8 items-center gap-2 rounded-sm px-2 text-base text-ink-2 hover:bg-hover">
                      <input
                        type="checkbox"
                        checked={userIds.includes(p.id)}
                        onChange={() => undefined}
                        // Shift-click selects the range from the last one clicked; a plain or Cmd/Ctrl click toggles one.
                        onClick={(e) => {
                          const next = pick(shownPeople.map((x) => x.id), { ids: new Set(userIds), anchor }, p.id, { toggle: true, range: e.shiftKey });
                          setUserIds([...next.ids]);
                          setAnchor(next.anchor);
                        }}
                        className="size-4 accent-(--accent)"
                      />
                      {p.name}
                    </label>
                  ))}
                  {!shownPeople.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{tr("noOne")}</p> : null}
                </div>
              </div>
            ) : null}
          </fieldset>

          {opts.personProps.length > 1 ? (
            <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
              {tr("personColumn")}
              <select value={personPropId} onChange={(e) => setPersonPropId(e.target.value)} className={selectClass}>
                {opts.personProps.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {opts.dateProps.length ? (
            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 text-base text-ink-2">
                <input type="checkbox" checked={perMonth} onChange={(e) => setPerMonth(e.target.checked)} className="size-4 accent-(--accent)" />
                {tr("perMonth")}
              </label>
              {perMonth ? (
                <div className="flex flex-wrap items-end gap-2 pl-6">
                  <label className="flex flex-col gap-1 text-sm text-ink-3">
                    {tr("monthFrom")}
                    <input type="month" value={from} onChange={(e) => setFrom(e.target.value)} className={cx(selectClass, "w-40")} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-ink-3">
                    {tr("monthTo")}
                    <input type="month" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={cx(selectClass, "w-40")} />
                  </label>
                  {opts.dateProps.length > 1 ? (
                    <label className="flex flex-col gap-1 text-sm text-ink-3">
                      {tr("into")}
                      <select value={monthPropId} onChange={(e) => setMonthPropId(e.target.value)} className={selectClass}>
                        {opts.dateProps.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <label className="flex items-center gap-2 text-base text-ink-2">
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} className="size-4 accent-(--accent)" />
            Copy amounts from each person&apos;s last row
          </label>

          <p role="status" aria-live="polite" className={cx("text-sm", error ? "text-danger-ink" : "text-ink-3")}>
            {error ??
              (summary
                ? tr("summary", {
                    rows: tr("rows", { count: summary.added }),
                    people: tr("people", { count: summary.people }),
                    months: perMonth ? ` × ${tr("months", { count: summary.months })}` : "",
                    skips: summary.skipped ? ` ${tr("skips", { count: summary.skipped, s: "s" })}` : "",
                  })
                : input
                  ? tr("counting")
                  : tr("pickWho"))}
          </p>
        </div>
      )}
    </Dialog>
  );
}

/** The table toolbar's "New ▾": New adds a row (using the default template if set); the chevron offers templates, Empty row and "Add people…". */
export function NewRowButton({
  databaseId,
  viewId = null,
  viewDefaultId = null,
  onNew,
  disabled,
  canManageTemplates = true,
  onAdded,
}: {
  databaseId: string;
  viewId?: string | null;
  viewDefaultId?: string | null;
  onNew: (templateId?: string | null) => void;
  disabled?: boolean;
  canManageTemplates?: boolean;
  onAdded?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const tr = useTranslations("database.bulkAdd");
  return (
    <span className="ml-1 flex items-center">
      <Button size="sm" variant="primary" icon={<IconPlus size={14} />} onClick={() => onNew(undefined)} disabled={disabled} className="rounded-r-none!">
        {tr("new")}
      </Button>
      <DM.Root modal={false}>
        <DM.Trigger asChild>
          <Button size="sm" variant="primary" aria-label={tr("moreWays")} className="rounded-l-none! border-l-[color-mix(in_oklch,var(--accent-ink)_28%,transparent)]! px-1.5">
            <IconChevronDown size={14} />
          </Button>
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" sideOffset={4} className={menuClass}>
            <RowTemplateItems databaseId={databaseId} viewId={viewId} viewDefaultId={viewDefaultId} onNew={onNew} canManage={canManageTemplates} />
            <DM.Item className={itemClass} onSelect={() => setOpen(true)}>
              <IconUsers size={15} /> {tr("addPeople")}
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      {open ? <BulkAddDialog databaseId={databaseId} open onClose={() => setOpen(false)} onAdded={onAdded ?? (() => router.refresh())} /> : null}
    </span>
  );
}

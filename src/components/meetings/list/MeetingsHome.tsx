"use client";

/*
 * 7.3 Meetings home (spec "Meetings list, details and search", MT-1, MT-10, MT-12): "New meeting" and "Upload
 * recording", search (300 ms after typing stops, hits say where they matched), filters kept in the URL (browser only,
 * not saved), a pinned row for a meeting still recording, then the list grouped Today, Yesterday, This week and by
 * month, 30 at a time with "Load more".
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type CSSProperties } from "react";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk, IconChevronDown, IconClose, IconMeetings, IconPlus, IconSearch, IconUpload } from "@/components/ui/icons";
import { Segmented } from "@/components/editor/components/Settings";
import { dateParts, displayTitle } from "@/lib/meetings/templates";
import { listMeetings, searchMeetings } from "@/server/meeting-actions";
import type { MeetingListItem, MeetingSearchHit } from "@/server/meetings/service";
import { PagePicker } from "../start/PagePicker";
import { stateText, usePlatformChoice, type PlatformChoice } from "../start/PlatformPicker";
import { Popover } from "@/components/ui/Popover";
import { PLATFORM_LABEL } from "@/lib/integrations";
import { StartDialog, type MeetingFormContext, type StartContext } from "../start/StartDialog";
import { UploadDialog } from "../start/UploadDialog";
import { duration, groupLabel } from "./group";

export type ListFilter = {
  mine?: true;
  templateId?: string;
  personId?: string;
  status?: "scheduled" | "recording" | "paused" | "processing" | "ready" | "failed" | "cancelled";
  linkedPageId?: string;
  from?: string;
  to?: string;
};
type Page = { items: MeetingListItem[]; nextCursor: string | null };

const STATUS: Record<string, { label: string; className: string }> = {
  recording: { label: "Recording", className: "bg-danger-soft text-danger-ink" },
  paused: { label: "Paused", className: "bg-warning-soft text-warning-ink" },
  processing: { label: "Processing", className: "bg-info-soft text-info-ink" },
  ready: { label: "Ready", className: "bg-success-soft text-success-ink" },
  failed: { label: "Failed", className: "bg-danger-soft text-danger-ink" },
  scheduled: { label: "Planned", className: "bg-info-soft text-info-ink" },
  cancelled: { label: "Cancelled", className: "bg-hover text-ink-3" },
};
const filterSelect = cx(fieldClass, "border-line-input h-11 w-auto max-w-44 px-2 text-sm min-[768px]:h-8");
const rowLink = "rounded-md transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

/** 754000 → "12:34"; an hour or more → "1:02:03". */
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
};

export function MeetingsHome({
  meId,
  filter,
  pageTitle,
  initial,
  error,
  live,
  canStart,
  blocked,
  consentText,
  maxUploadMb,
  ctx,
  startContext,
}: {
  meId: string;
  filter: ListFilter;
  pageTitle: string | null;
  initial: Page;
  error: string | null;
  live: MeetingListItem[];
  canStart: boolean;
  blocked: string | null;
  consentText: string;
  maxUploadMb: number;
  ctx: MeetingFormContext;
  startContext?: StartContext | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [platform, setPlatform] = usePlatformChoice(ctx.defaultPlatform);
  const [dialog, setDialog] = useState<"start" | "upload" | null>(startContext ? "start" : null);
  const [page, setPage] = useState(initial);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MeetingSearchHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    const query = q.trim();
    if (!query) return void (setHits(null), setSearchError(null));
    let current = true;
    const t = setTimeout(
      () =>
        void searchMeetings(query).then((r) => {
          if (!current) return;
          setHits(r.ok ? r.data : []);
          setSearchError(r.ok ? null : r.error);
        }),
      300,
    );
    return () => ((current = false), clearTimeout(t));
  }, [q]);

  const setFilter = (patch: Partial<ListFilter> & { pageTitle?: string | null }) => {
    const next = { ...filter, ...patch };
    const sp = new URLSearchParams();
    if (next.mine) sp.set("mine", "1");
    if (next.templateId) sp.set("type", next.templateId);
    if (next.personId) sp.set("person", next.personId);
    if (next.status) sp.set("status", next.status);
    if (next.linkedPageId) sp.set("page", next.linkedPageId);
    const pt = "pageTitle" in patch ? patch.pageTitle : pageTitle;
    if (next.linkedPageId && pt) sp.set("pt", pt);
    if (next.from) sp.set("from", next.from);
    if (next.to) sp.set("to", next.to);
    const qs = sp.toString();
    startTransition(() => router.replace(qs ? `/meetings?${qs}` : "/meetings", { scroll: false }));
  };
  const filtered = Object.values(filter).some(Boolean);

  const loadMore = async () => {
    if (!page.nextCursor || more.busy) return;
    setMore({ busy: true, error: null });
    const r = await listMeetings({ ...filter, cursor: page.nextCursor });
    if (!r.ok) return setMore({ busy: false, error: r.error });
    setPage((p) => ({ items: [...p.items, ...r.data.items], nextCursor: r.data.nextCursor }));
    setMore({ busy: false, error: null });
  };

  const liveIds = new Set(live.map((m) => m.id));
  const rows = page.items.filter((m) => !liveIds.has(m.id));
  const groups: { label: string; items: MeetingListItem[] }[] = [];
  for (const m of rows) {
    const label = groupLabel(new Date(m.heldAt), ctx.timeZone);
    if (groups.at(-1)?.label === label) groups.at(-1)!.items.push(m);
    else groups.push({ label, items: [m] });
  }
  const empty = !rows.length && !live.length && !error;

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-title font-semibold">Meetings</h1>
        <span className="flex-1" />
        {canStart ? (
          <div className="flex gap-2">
            <Button variant="secondary" icon={<IconUpload size={14} />} disabled={Boolean(blocked)} onClick={() => setDialog("upload")}>
              Upload recording
            </Button>
            <NewMeetingButton disabled={Boolean(blocked)} platforms={ctx.platforms} platform={platform} onPick={(p) => (setPlatform(p), setDialog("start"))} onStart={() => setDialog("start")} />
          </div>
        ) : null}
        {canStart && blocked ? (
          <p className="flex w-full items-center gap-2 text-sm text-ink-3 sm:justify-end">
            <IconAtRisk size={14} className="shrink-0" />
            {blocked}
          </p>
        ) : null}
      </header>

      <div className="flex flex-col gap-3">
        <label className="relative block">
          <span className="sr-only">Search meetings</span>
          <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQ("")}
            placeholder="Search titles, notes, summaries and transcripts"
            maxLength={200}
            className={cx(fieldClass, "border-line-input h-11 pr-3 pl-8.5 text-base min-[768px]:h-9")}
          />
        </label>
        {hits === null ? (
          <div className={cx("flex items-center gap-2 transition-opacity sm:flex-wrap max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:*:shrink-0", pending && "opacity-60")}>
            <Segmented label="Whose meetings" value={filter.mine ? "mine" : "all"} onChange={(v) => setFilter({ mine: v === "mine" || undefined })} options={[["all", "All I can see"], ["mine", "Mine"]]} />
            <select aria-label="Type" value={filter.templateId ?? ""} onChange={(e) => setFilter({ templateId: e.target.value || undefined })} className={filterSelect}>
              <option value="">Any type</option>
              {ctx.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select aria-label="Person" value={filter.personId ?? ""} onChange={(e) => setFilter({ personId: e.target.value || undefined })} className={filterSelect}>
              <option value="">Anyone</option>
              {ctx.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === meId ? `${p.name} (you)` : p.name}
                </option>
              ))}
            </select>
            <select aria-label="Status" value={filter.status ?? ""} onChange={(e) => setFilter({ status: (e.target.value || undefined) as ListFilter["status"] })} className={filterSelect}>
              <option value="">Any status</option>
              {Object.entries(STATUS).map(([v, s]) => (
                <option key={v} value={v}>
                  {s.label}
                </option>
              ))}
            </select>
            <PagePicker
              value={filter.linkedPageId ? { id: filter.linkedPageId, title: pageTitle ?? "Linked page" } : null}
              onChange={(p) => setFilter({ linkedPageId: p?.id, pageTitle: p?.title ?? null })}
              placeholder="Project or client"
            />
            <span className="flex items-center gap-1.5 text-sm text-ink-3">
              <input type="date" aria-label="From date" value={filter.from ?? ""} max={filter.to} onChange={(e) => setFilter({ from: e.target.value || undefined })} className={cx(filterSelect, "num")} />
              to
              <input type="date" aria-label="To date" value={filter.to ?? ""} min={filter.from} onChange={(e) => setFilter({ to: e.target.value || undefined })} className={cx(filterSelect, "num")} />
            </span>
            {filtered ? (
              <Button
                size="sm"
                variant="ghost"
                icon={<IconClose size={12} />}
                onClick={() => startTransition(() => router.replace("/meetings", { scroll: false }))}
              >
                Clear
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {hits !== null ? (
        <SearchResults q={q.trim()} hits={hits} error={searchError} timeZone={ctx.timeZone} />
      ) : (
        <div className={cx("flex flex-col gap-6 transition-opacity", pending && "opacity-60")} aria-busy={pending || undefined}>
          {live.length ? (
            <ul className="flex flex-col gap-2" aria-label="In progress">
              {live.map((m) => (
                <li key={m.id}>
                  <Link href={`/meetings/${m.id}`} className={cx(rowLink, "flex items-center gap-3 border border-danger-soft bg-danger-soft/40 px-3 py-3")}>
                    <span aria-hidden className={cx("size-2.5 shrink-0 rounded-full", m.status === "recording" ? "animate-pulse bg-danger" : "bg-warning")} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-base font-medium text-ink">{displayTitle(m.title, new Date(m.heldAt), ctx.timeZone)}</span>
                      <span className="num text-sm text-ink-3">
                        {m.status === "recording" ? "Recording" : "Paused"} since {dateParts(new Date(m.heldAt), ctx.timeZone).time}
                        {m.ownerId === meId ? "" : ` · ${m.attendees[0]?.name ?? "Someone"}`}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-medium text-danger-ink">{m.ownerId === meId ? "Back to meeting" : "Watch live"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}

          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
              <IconAtRisk size={16} className="mt-px shrink-0" />
              {error}
            </p>
          ) : null}

          {empty ? (
            filtered ? (
              <div className="flex flex-col items-start gap-2 py-6">
                <p className="text-base text-ink-2">No meetings match these filters.</p>
                <Button size="sm" onClick={() => startTransition(() => router.replace("/meetings", { scroll: false }))}>
                  Clear filters
                </Button>
              </div>
            ) : (
              <EmptyState canStart={canStart} blocked={blocked} onStart={() => setDialog("start")} onUpload={() => setDialog("upload")} />
            )
          ) : null}

          {groups.map((g) => (
            <section key={g.label} aria-label={g.label} className="flex flex-col gap-1">
              <h2 className="px-2 text-sm font-medium text-ink-3">{g.label}</h2>
              <ul className="-mx-0 flex flex-col">
                {g.items.map((m, i) => (
                  <MeetingRow key={m.id} m={m} i={i} timeZone={ctx.timeZone} withDate={!["Today", "Yesterday"].includes(g.label)} />
                ))}
              </ul>
            </section>
          ))}

          {page.nextCursor ? (
            <div className="flex flex-col items-center gap-2">
              <Button onClick={() => void loadMore()} disabled={more.busy}>
                {more.busy ? "Loading…" : "Load more"}
              </Button>
              {more.error ? <p className="text-sm text-danger-ink">{more.error}</p> : null}
            </div>
          ) : null}
        </div>
      )}

      {canStart && !blocked ? (
        <>
          <StartDialog platform={platform} onPlatform={setPlatform} open={dialog === "start"} onOpenChange={(o) => setDialog(o ? "start" : null)} consentText={consentText} startContext={startContext} {...ctx} />
          <UploadDialog open={dialog === "upload"} onOpenChange={(o) => setDialog(o ? "upload" : null)} maxUploadMb={maxUploadMb} {...ctx} />
        </>
      ) : null}
    </div>
  );
}

/** Split button: the main part opens Start with the person's platform, the caret picks another (it remembers the choice). */
function NewMeetingButton({ disabled, platforms, platform, onPick, onStart }: { disabled: boolean; platforms: MeetingFormContext["platforms"]; platform: PlatformChoice; onPick: (p: PlatformChoice) => void; onStart: () => void }) {
  const [open, setOpen] = useState(false);
  const item = "flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none";
  return (
    <div className="inline-flex">
      <Button variant="primary" icon={<IconPlus size={14} />} disabled={disabled} onClick={onStart} className="rounded-r-none" title={`New meeting with ${PLATFORM_LABEL[platform]}`}>
        New meeting
      </Button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        className="w-64 p-1"
        trigger={
          <Button variant="primary" aria-label="Choose video platform" disabled={disabled} className="rounded-l-none border-l border-l-accent-ink/30 px-1.5">
            <IconChevronDown size={14} />
          </Button>
        }
      >
        <div role="menu" aria-label="Video platform" className="flex flex-col">
          <p className="px-2.5 pt-1.5 pb-1 text-xs text-ink-3">Create the meeting with</p>
          {platforms.map((p) => (
            <button key={p.id} type="button" role="menuitemradio" aria-checked={platform === p.id} className={item} onClick={() => (setOpen(false), onPick(p.id))}>
              <span className="flex-1">{PLATFORM_LABEL[p.id]}</span>
              <span className={cx("text-xs", p.state === "ready" ? "text-success-ink" : "text-ink-3")}>{stateText(p)}</span>
            </button>
          ))}
          <button type="button" role="menuitemradio" aria-checked={platform === "none"} className={item} onClick={() => (setOpen(false), onPick("none"))}>
            <span className="flex-1">No video link (in person)</span>
          </button>
        </div>
      </Popover>
    </div>
  );
}

function MeetingRow({ m, i, timeZone, withDate }: { m: MeetingListItem; i: number; timeZone: string; withDate: boolean }) {
  const at = new Date(m.heldAt);
  const { date, time } = dateParts(at, timeZone);
  const len = duration(m.recordedMs);
  const status = STATUS[m.status];
  const more = m.attendeeCount - m.attendees.length;
  return (
    <li style={{ "--i": Math.min(i, 12) } as CSSProperties} className="enter">
      <Link href={`/meetings/${m.id}`} className={cx(rowLink, "flex items-center gap-3 px-2 py-2.5 pointer-coarse:py-3")}>
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-sunken text-base">
          {m.iconEmoji ?? <IconMeetings size={16} className="text-ink-3" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base font-medium text-ink">{displayTitle(m.title, at, timeZone)}</span>
          <span className="num truncate text-sm text-ink-3">
            {withDate ? `${date}, ` : ""}
            {time}
            {len ? ` · ${len}` : ""}
            {m.typeName ? ` · ${m.typeName}` : ""}
            {m.actionItemsTotal ? ` · ${m.actionItemsSent} of ${m.actionItemsTotal} sent` : ""}
          </span>
        </span>
        {m.attendees.length ? (
          <span className="hidden shrink-0 items-center sm:flex" aria-label={`${m.attendeeCount} attendee${m.attendeeCount === 1 ? "" : "s"}`}>
            {m.attendees.map((a, n) => (
              <span key={`${a.userId ?? a.name}${n}`} title={a.name} className="-ml-1.5 rounded-full ring-2 ring-canvas first:ml-0">
                <Avatar name={a.name} />
              </span>
            ))}
            {more > 0 ? <span className="num ml-1.5 text-xs text-ink-3">+{more}</span> : null}
          </span>
        ) : null}
        {status ? (
          <span title={m.status === "failed" ? (m.failureReason ?? undefined) : undefined} className={cx("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium", status.className)}>
            {status.label}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

function SearchResults({ q, hits, error, timeZone }: { q: string; hits: MeetingSearchHit[]; error: string | null; timeZone: string }) {
  if (error) return <p role="alert" className="text-sm text-danger-ink">{error}</p>;
  if (!hits.length)
    return (
      <div className="flex flex-col gap-1 py-6" aria-live="polite">
        <p className="text-base text-ink-2">No meetings match &ldquo;{q}&rdquo;.</p>
        {/[a-z]/i.test(q) ? <p className="text-sm text-ink-3">For Hindi, try the word in Hindi letters, as it was spoken.</p> : null}
      </div>
    );
  return (
    <ul className="flex flex-col" aria-live="polite" aria-label="Search results">
      {hits.map((h) => {
        const at = new Date(h.heldAt);
        const where = h.where === "Transcript" && h.atMs !== null ? `Transcript at ${clock(h.atMs)}` : h.snippet.startsWith("Speaker: ") ? "Speaker" : h.where;
        const href = h.segmentId ? `/meetings/${h.id}?seg=${h.segmentId}&q=${encodeURIComponent(q)}` : `/meetings/${h.id}`;
        return (
          <li key={`${h.id}${h.where}`}>
            <Link href={href} className={cx(rowLink, "flex flex-col gap-0.5 px-2 py-2.5")}>
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-base font-medium text-ink">{displayTitle(h.title, at, timeZone)}</span>
                <span className="num shrink-0 text-sm text-ink-3">{dateParts(at, timeZone).date}</span>
              </span>
              <span className="flex items-baseline gap-2 text-sm">
                <span className="num shrink-0 rounded-sm bg-accent-soft px-1.5 py-px text-xs font-medium text-accent">{where}</span>
                {h.where === "Title" ? null : <span className="line-clamp-2 text-ink-2">{h.snippet.replace(/^Speaker: /, "")}</span>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function EmptyState({ canStart, blocked, onStart, onUpload }: { canStart: boolean; blocked: string | null; onStart: () => void; onUpload: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong px-6 py-14 text-center">
      <span className="grid size-11 place-items-center rounded-full bg-accent-soft text-accent">
        <IconMeetings size={20} />
      </span>
      <h2 className="text-base font-semibold text-ink">{canStart ? "Record your first meeting" : "No meetings yet"}</h2>
      <p className="max-w-sm text-sm text-ink-3">
        {canStart
          ? "Record in the room or on a call and get a transcript, notes, a summary and action items. Or upload a recording you already have."
          : "Meetings shared with you show up here."}
      </p>
      {canStart ? (
        blocked ? (
          <p className="text-sm text-ink-2">{blocked}</p>
        ) : (
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Button variant="primary" icon={<IconPlus size={14} />} onClick={onStart}>
              New meeting
            </Button>
            <Button variant="ghost" icon={<IconUpload size={14} />} onClick={onUpload}>
              Upload recording
            </Button>
          </div>
        )
      ) : null}
    </div>
  );
}

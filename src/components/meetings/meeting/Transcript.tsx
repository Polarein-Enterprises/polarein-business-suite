"use client";
/*
 * 7.3 transcript (MT-2, MT-9, MT-17): one list for the live view and the finished meeting. Final lines with speaker and
 * time, grey partial text while live, grey bars for gaps, thin lines for pauses. Live: follows the newest line until
 * the person scrolls up ("Jump to latest"). Finished: search, click a line to fix it (Enter saves, Escape cancels),
 * Undo edit, show hidden echo lines. "Who is this?" on a speaker name. Times seek the audio when there is some.
 * Per-person view options kept in the browser (MT-2, MT-17): text size, auto-scroll, timestamps, show edits.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { assignSpeaker, assignSpeakerByName, editSegment, revertSegment } from "@/server/meeting-actions";
import { clock } from "@/lib/meetings/transcript";
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/ui/Avatar";
import { checkClass } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconChevronDown, IconChevronUp, IconPlus, IconSearch } from "@/components/ui/icons";
import { useUserLocale } from "@/i18n/user-locale";
import { act, fmtTime, type Gap, type Pause, type Segment } from "./shared";

const GAP_REASONS = ["network", "mic_lost", "tab_ended", "browser_closed", "server_restart", "unknown"];
const PREFS_KEY = "pbs.transcript.prefs";
type Prefs = { large: boolean; autoScroll: boolean; times: boolean; edits: boolean };
const DEFAULT_PREFS: Prefs = { large: false, autoScroll: true, times: true, edits: true };

/** One view option: a tick and its words, never wrapped. */
const optClass = "flex items-center gap-2 whitespace-nowrap";

export type LivePartial = { channel: string; text: string; startMs: number };

type Props = {
  meetingId: string;
  segments: Segment[];
  gaps: Gap[];
  pauses: Pause[];
  partials?: LivePartial[];
  live?: boolean;
  nameOf: (label: string) => string;
  attendees: { id: string; name: string; speakerLabel: string | null }[];
  timeZone: string;
  canName: boolean;
  canEdit?: boolean;
  /** The line the audio is playing (ms), for a highlight. */
  playingMs?: number | null;
  onSeek?: (ms: number) => void;
  onAddToNotes?: (s: Segment) => void;
  onSegmentsChange?: (next: Segment[]) => void;
  onChanged?: () => void;
  /** Scroll to this line and flash it (from a summary chip or a search hit). */
  focus?: { id: string; n: number } | null;
  initialQuery?: string;
  showHidden?: boolean;
  onShowHidden?: (v: boolean) => void;
  fail: (msg: string) => void;
  className?: string;
};

type Item = { at: number; kind: "seg"; s: Segment } | { at: number; kind: "gap"; g: Gap } | { at: number; kind: "pause"; p: Pause };

function highlight(text: string, q: string): ReactNode {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return text;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(re).map((part, i) => (i % 2 ? <mark key={i} className="rounded-xs bg-warning-soft text-ink">{part}</mark> : part));
}

export function Transcript(p: Props) {
  const t = useTranslations("meetings.transcript");
  const loc = useUserLocale();
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => {
    try {
      setPrefs({ ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") });
    } catch {
      /* keep the defaults */
    }
  }, []);
  const setPref = (k: keyof Prefs, v: boolean) =>
    setPrefs((cur) => {
      const next = { ...cur, [k]: v };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* private mode: the choice lasts until reload */
      }
      return next;
    });
  const text = prefs.large ? "text-lg" : "text-base";
  const [q, setQ] = useState(p.initialQuery ?? "");
  const [hit, setHit] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [flash, setFlash] = useState<string | null>(null);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [
      ...p.segments.map((s) => ({ at: s.startMs, kind: "seg" as const, s })),
      ...p.gaps.map((g) => ({ at: g.startMs, kind: "gap" as const, g })),
      ...p.pauses.map((x) => ({ at: x.at_ms, kind: "pause" as const, p: x })),
    ];
    return out.sort((a, b) => a.at - b.at);
  }, [p.segments, p.gaps, p.pauses]);

  const matches = useMemo(() => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return terms.length ? p.segments.filter((s) => terms.every((t) => s.text.toLowerCase().includes(t))).map((s) => s.id) : [];
  }, [q, p.segments]);

  const scrollTo = (id: string) => {
    const el = box.current?.querySelector<HTMLElement>(`[data-seg="${CSS.escape(id)}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(id);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 1800);
    return true;
  };

  // Live: keep the newest line in view while following.
  useEffect(() => {
    const el = box.current;
    if (!p.live || !el) return;
    if (follow && prefs.autoScroll) el.scrollTop = el.scrollHeight;
    else setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 48); // auto-scroll off: new lines may push the end out of view
  }, [p.live, follow, prefs.autoScroll, p.segments.length, p.partials]);

  useEffect(() => {
    if (!p.focus) return;
    setFollow(false);
    let tries = 0;
    const t = setInterval(() => (scrollTo(p.focus!.id) || ++tries > 20) && clearInterval(t), 100);
    return () => clearInterval(t);
  }, [p.focus]);

  useEffect(() => {
    if (matches.length) scrollTo(matches[Math.min(hit, matches.length - 1)]);
  }, [hit, matches]);

  const save = async (s: Segment) => {
    const text = draft.trim();
    setEditing(null);
    if (!text || text === s.text) return;
    p.onSegmentsChange?.(p.segments.map((x) => (x.id === s.id ? { ...x, text, edited: true } : x)));
    if ((await act(editSegment(s.id, text), p.fail)) === undefined) p.onSegmentsChange?.(p.segments);
    else p.onChanged?.();
  };
  const undo = async (s: Segment) => {
    if ((await act(revertSegment(s.id), p.fail)) !== undefined) p.onChanged?.();
  };

  const playingId = p.playingMs == null ? null : p.segments.findLast((s) => s.startMs <= p.playingMs!)?.id;
  let prevLabel = "";

  return (
    <div className={cx("relative flex min-h-0 flex-col", p.className)}>
      {/* Search first and wide, with the text size beside it; then every view option in one group (two columns on a phone). */}
      <div className="flex flex-col gap-2 pb-3 text-sm text-ink-2">
        <div className="flex items-center gap-2">
          {!p.live ? (
            <>
              <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm border border-line-input bg-field px-2.5 text-sm text-ink transition-colors focus-within:border-accent focus-within:bg-canvas pointer-coarse:h-11">
                <IconSearch size={14} className="shrink-0 text-ink-3" />
                <input
                  value={q}
                  onChange={(e) => (setQ(e.target.value), setHit(0))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && matches.length) setHit((h) => (e.shiftKey ? (h - 1 + matches.length) % matches.length : (h + 1) % matches.length));
                    if (e.key === "Escape") setQ("");
                  }}
                  placeholder={t("search")}
                  aria-label={t("search")}
                  className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-3"
                />
                {q.trim() ? <span className="shrink-0 text-xs text-ink-3 num">{matches.length ? t("matchOf", { index: Math.min(hit, matches.length - 1) + 1, total: matches.length }) : t("noMatches")}</span> : null}
              </label>
              {matches.length > 1 ? (
                <span className="flex shrink-0">
                  <Button variant="ghost" size="sm" className="pointer-coarse:size-11" aria-label={t("previous")} title={t("previous")} onClick={() => setHit((h) => (h - 1 + matches.length) % matches.length)}><IconChevronUp size={14} /></Button>
                  <Button variant="ghost" size="sm" className="pointer-coarse:size-11" aria-label={t("next")} title={t("next")} onClick={() => setHit((h) => (h + 1) % matches.length)}><IconChevronDown size={14} /></Button>
                </span>
              ) : null}
            </>
          ) : null}
          <span role="group" aria-label={t("textSize")} className={cx("flex h-8 shrink-0 rounded-sm bg-hover p-0.5 pointer-coarse:h-11", matches.length > 1 && "max-sm:hidden")}>
            {(["Normal", "Large"] as const).map((l) => (
              <button key={l} type="button" aria-pressed={prefs.large === (l === "Large")} onClick={() => setPref("large", l === "Large")} className={cx("h-full rounded-xs px-2.5 text-xs transition-colors", prefs.large === (l === "Large") ? "bg-surface-raised font-medium text-ink shadow-xs" : "text-ink-3 hover:text-ink")}>
                {l === "Large" ? t("large") : t("normal")}
              </button>
            ))}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-4 sm:flex sm:flex-wrap sm:items-center sm:gap-x-5 sm:gap-y-1">
          {([["autoScroll", t("autoScroll")], ["times", t("times")], ...(p.live ? [] : [["edits", t("edits")]])] as [keyof Prefs, string][]).map(([k, l]) => (
            <label key={k} className={optClass}>
              <input type="checkbox" checked={prefs[k]} onChange={(e) => setPref(k, e.target.checked)} className={checkClass} />
              {l}
            </label>
          ))}
          {!p.live && p.onShowHidden ? (
            <label className={optClass}>
              <input type="checkbox" checked={Boolean(p.showHidden)} onChange={(e) => p.onShowHidden!(e.target.checked)} className={checkClass} />
              {t("hidden")}
            </label>
          ) : null}
        </div>
      </div>
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (p.live) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        role="log"
        aria-live={p.live ? "polite" : undefined}
        aria-label={t("label")}
      >
        {!items.length && !p.partials?.some((x) => x.text) ? (
          <p className="py-12 text-center text-sm text-ink-3">{p.live ? t("liveEmpty") : t("empty")}</p>
        ) : null}
        <ol className="flex flex-col">
          {items.map((it) => {
            if (it.kind === "gap")
              return (
                <li key={`g${it.g.id}`} className="my-2 rounded-sm bg-surface-sunken px-3 py-1.5 text-xs text-ink-3 num">
                  {t("notRecorded", { from: clock(it.g.startMs), to: clock(it.g.endMs) })}
                  {it.g.channel === "tab" ? t("them") : it.g.channel === "mic" && p.segments.some((s) => s.speakerLabel === "them") ? t("us") : ""} ({GAP_REASONS.includes(it.g.reason) ? t(`gapReason.${it.g.reason}`) : it.g.reason})
                  {it.g.status === "repairing" ? t("filling") : ""}
                </li>
              );
            if (it.kind === "pause")
              return (
                <li key={`p${it.p.wall_start}`} className="my-2 flex items-center gap-3 text-xs text-ink-3 num">
                  <span className="h-px flex-1 bg-line" />
                  {t("paused", { time: fmtTime(it.p.wall_start, p.timeZone, loc) })}
                  {it.p.wall_end ? t("until", { time: fmtTime(it.p.wall_end, p.timeZone, loc) }) : ""}
                  <span className="h-px flex-1 bg-line" />
                </li>
              );
            const s = it.s;
            const showName = s.speakerLabel !== prevLabel;
            prevLabel = s.speakerLabel;
            const isEditing = editing === s.id;
            return (
              <li
                key={s.id}
                data-seg={s.id}
                className={cx(
                  "group/line relative rounded-sm px-2 py-1 transition-colors",
                  showName && "mt-3 first:mt-0",
                  flash === s.id && "bg-accent-soft",
                  playingId === s.id && "bg-hover",
                  s.isSuppressed && "opacity-50",
                )}
              >
                {/* The speaker heads the group: the initials sit in the time column, the name over the text. */}
                {showName ? (
                  <div className={cx("flex items-center pb-0.5", prefs.times ? "gap-3" : "gap-2")}>
                    <span className={cx("flex shrink-0", prefs.times && "w-12")}><Avatar name={p.nameOf(s.speakerLabel)} seed={s.speakerLabel} size="sm" /></span>
                    <Speaker label={s.speakerLabel} name={p.nameOf(s.speakerLabel)} {...p} />
                  </div>
                ) : null}
                <div className={cx("flex items-start gap-3", text)}>
                {prefs.times ? <button
                  type="button"
                  disabled={!p.onSeek}
                  onClick={() => p.onSeek?.(s.startMs)}
                  className="w-12 shrink-0 text-left text-xs leading-[inherit] text-ink-3 num enabled:hover:text-accent-text disabled:cursor-default"
                  aria-label={p.onSeek ? t("playFrom", { time: clock(s.startMs) }) : undefined}
                >
                  {clock(s.startMs)}
                </button> : null}
                <div className="min-w-0 max-w-[72ch] flex-1">
                  {isEditing ? (
                    <div className="flex flex-col gap-1.5">
                      <textarea
                        autoFocus
                        value={draft}
                        rows={Math.min(8, Math.ceil(draft.length / 70) + 1)}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), void save(s));
                          if (e.key === "Escape") setEditing(null);
                        }}
                        aria-label={t("lineText")}
                        className={cx("w-full resize-none rounded-sm border border-accent bg-field px-2 py-1 text-ink outline-none", text)}
                      />
                      <span className="flex gap-1.5">
                        <Button size="sm" variant="primary" onClick={() => void save(s)}>{t("save")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>{t("cancel")}</Button>
                      </span>
                    </div>
                  ) : p.canEdit && !s.isSuppressed ? (
                    <button type="button" onClick={() => (setEditing(s.id), setDraft(s.text))} className={cx("no-tap-area w-full cursor-text rounded-xs text-left text-ink hover:bg-hover/60", text)} title={t("clickToFix")}>
                      {highlight(s.text, q)}
                    </button>
                  ) : (
                    <p className={cx("text-ink", text)}>{highlight(s.text, q)}</p>
                  )}
                  {s.edited && !isEditing && prefs.edits ? (
                    <span className="mt-0.5 flex items-center gap-2 text-xs text-ink-3">
                      <span title={s.original ?? undefined}>{t("edited")}</span>
                      {p.canEdit ? <button type="button" onClick={() => void undo(s)} className="rounded-xs hover:text-ink hover:underline">{t("undo")}</button> : null}
                    </span>
                  ) : null}
                </div>
                </div>
                {p.onAddToNotes && !isEditing ? (
                  <button
                    type="button"
                    onClick={() => p.onAddToNotes!(s)}
                    aria-label={t("addToNotes")}
                    title={t("addToNotes")}
                    className="absolute top-1 right-1 grid size-6 place-items-center rounded-xs bg-surface-raised text-ink-3 opacity-0 shadow-sm transition-opacity group-hover/line:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-60"
                  >
                    <IconPlus size={14} />
                  </button>
                ) : null}
              </li>
            );
          })}
          {p.partials
            ?.filter((x) => x.text)
            .map((x) => (
              <li key={`partial-${x.channel}`} className={cx("mt-2 flex items-start gap-3 px-2 py-1", text)}>
                {prefs.times ? <span className="w-12 shrink-0 text-xs leading-[inherit] text-ink-4 num">{clock(x.startMs)}</span> : null}
                <p className={cx("min-w-0 flex-1 text-ink-3 italic", text)}>{x.text}</p>
              </li>
            ))}
        </ol>
      </div>
      {p.live && !follow ? (
        <button
          type="button"
          onClick={() => {
            setFollow(true);
            const el = box.current;
            if (el) el.scrollTop = el.scrollHeight;
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-accent px-3 py-1 text-sm font-medium text-accent-ink shadow-md pop-in"
        >
          {t("latest")}
        </button>
      ) : null}
    </div>
  );
}

function Speaker({ label, name, meetingId, attendees, canName, fail, onChanged }: Props & { label: string; name: string }) {
  const t = useTranslations("meetings.transcript");
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState("");
  if (!canName) return <p className="text-sm font-medium text-ink-2">{name}</p>;
  const pick = async (attendeeId: string | null) => {
    setOpen(false);
    if ((await act(assignSpeaker(meetingId, label, attendeeId), fail)) !== undefined) onChanged?.();
  };
  const byName = async () => {
    if (!other.trim()) return;
    setOpen(false);
    if ((await act(assignSpeakerByName(meetingId, label, other.trim()), fail)) !== undefined) (setOther(""), onChanged?.());
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      className="w-60 p-1"
      trigger={
        <button type="button" className="-ml-1 rounded-xs px-1 text-sm font-medium text-ink-2 hover:bg-hover hover:text-ink" title={t("whoIsThis")}>
          {name}
        </button>
      }
    >
      <p className="px-2 py-1.5 text-xs text-ink-3">{t("whoIsThis")}</p>
      {attendees.map((a) => (
        <button key={a.id} type="button" onClick={() => void pick(a.id)} className={cx("flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-11", a.speakerLabel === label && "font-medium text-accent-text")}>
          {a.name}
        </button>
      ))}
      {attendees.some((a) => a.speakerLabel === label) ? (
        <button type="button" onClick={() => void pick(null)} className="flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm text-ink-3 hover:bg-hover">
          {t("clearName")}
        </button>
      ) : null}
      <form onSubmit={(e) => (e.preventDefault(), e.stopPropagation())} className="mt-1 border-t border-line p-1.5">
        <input value={other} onChange={(e) => setOther(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), e.stopPropagation(), void byName())} maxLength={80} placeholder={t("someoneElse")} aria-label={t("name")} className="h-8 w-full rounded-sm border border-line bg-field px-2 text-sm text-ink outline-none focus:border-accent" />
      </form>
    </Popover>
  );
}

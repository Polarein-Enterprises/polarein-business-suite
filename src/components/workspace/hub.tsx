"use client";

/*
 * The work-hub widgets (src/lib/home-layout.ts): the header with quick actions, My tasks, Today's meetings, Recently
 * visited, Activity and Quick note. Primitives (Section, rows, settings controls) come from widgets.tsx; Home.tsx frames them.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useContext, useEffect, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { createPage } from "@/server/actions";
import { capture } from "@/server/capture-actions";
import { loadMyTasks } from "@/server/component-actions";
import { createDatabase } from "@/server/database-actions";
import { Row } from "@/components/editor/components/Settings";
import { Button } from "@/components/ui/Button";
import { SkeletonText } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconMeetings, IconPage, IconPencil, IconPlus, IconTable } from "@/components/ui/icons";
import { fieldClass } from "@/components/ui/Input";
import type { Widget } from "@/lib/home-layout";
import { localToday, type Task } from "@/lib/components";
import { groupTasks } from "@/lib/home-hub";
import { formatDate, formatTime } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";
import { Check, Empty, FrameCtx, Glyph, HEADER_LINK, ROW_HOVER, Section, Title, control, tsOptions, useAgo, useMounted, type HomeData, type Props } from "./widgets";
import { PageLink } from "./PageLink";

const pageGlyph = (emoji: string | null, kind?: string) => <Glyph emoji={emoji} fallback={kind === "database" ? <IconTable size={16} className="text-ink-3" /> : <IconPage size={16} className="text-ink-3" />} />;

/* Header ------------------------------------------------------------------------------------------------ */

/** `quickNote`: the quick-note widget is on the page, so the header has no "Capture" button of its own. */
export function Greeting({ w, data, toolbar, quickNote }: Omit<Props<"greeting">, "set"> & { toolbar?: ReactNode; quickNote?: boolean }) {
  const f = useContext(FrameCtx);
  const router = useRouter();
  const mounted = useMounted();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const t = useTranslations("workspace.home");
  const loc = useUserLocale();
  const browser = new Intl.DateTimeFormat().resolvedOptions();
  const now = new Date();
  // The hour in the chosen time zone, else the browser's, so the greeting agrees with the date below.
  const h = loc.timeZone ? Number(formatTime(now, { language: "en", timeZone: loc.timeZone }, { locale: "en-GB", timeZone: loc.timeZone }, { hour: "2-digit", hourCycle: "h23" })) : now.getHours();
  const time = !mounted ? "none" : h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : "evening"; // 17:00 to 04:59 is evening, so a late night is never "morning"
  const first = data.meName.split(/\s+/)[0];
  const { counts } = data;
  const make = (fn: () => ReturnType<typeof createPage>) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      router.push(`/p/${r.data}`);
    });
  const title = w.settings.title || t("greeting", { time, named: first ? "yes" : "no", name: first });
  return (
    <header className="flex flex-col gap-3 pb-1">
      <div className="flex min-h-9 items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="flex min-w-0 items-center gap-2 text-title font-semibold text-ink">
            {f?.grip}
            <span className="truncate" suppressHydrationWarning>
              {title}
            </span>
          </h1>
          <p className="num text-sm text-ink-3" suppressHydrationWarning>
            {mounted ? formatDate(now, loc, browser, { weekday: "long", day: "numeric", month: "long" }) : " "}
            {w.settings.showStats ? (
              <>
                {" · "}
                <span className="text-ink-2">{data.workspaceName}</span> · {t("teamspaces", { count: counts.teamspaces })} · {t("pages", { count: counts.pages })} · {t("people", { count: counts.people })}
              </>
            ) : null}
          </p>
        </div>
        {f ? f.controls : toolbar}
      </div>
      {w.settings.actions ? (
        <div className="flex flex-wrap items-center gap-2" aria-busy={pending}>
          <Button size="md" variant="primary" icon={<IconPlus size={14} />} disabled={pending} onClick={() => make(() => createPage({ teamspaceId: null }))}>
            {t("newPage")}
          </Button>
          <Button size="md" variant="secondary" icon={<IconTable size={14} />} disabled={pending} onClick={() => make(() => createDatabase({ teamspaceId: null, template: "blank" }))}>
            {t("newTable")}
          </Button>
          <Button size="md" variant="secondary" asChild>
            <Link href="/meetings?new=1">
              <IconMeetings size={14} />
              {t("startMeeting")}
            </Link>
          </Button>
          {quickNote ? null : (
            <Button size="md" variant="secondary" asChild>
              <Link href="/capture">
                <IconPencil size={14} />
                {t("capture")}
              </Link>
            </Button>
          )}
          {error ? (
            <span role="alert" className="text-sm text-danger-ink">
              {error}
            </span>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

/* My tasks ---------------------------------------------------------------------------------------------- */

export function Tasks({ w }: Omit<Props<"tasks">, "set" | "data">) {
  const s = w.settings;
  const th = useTranslations("workspace.home");
  const tt = useTranslations("workspace.home.tasks");
  const loc = useUserLocale();
  const [state, setState] = useState<{ tasks: Task[] } | { error: string } | null>(null);
  const today = useMounted() ? localToday() : null;
  useEffect(() => {
    if (!today) return;
    let live = true;
    void loadMyTasks(today).then((r) => live && setState(r.ok ? { tasks: r.data } : { error: r.error }));
    return () => {
      live = false;
    };
  }, [today]);
  const all = state && "tasks" in state ? state.tasks : null;
  const groups = all && today ? groupTasks(all.filter((t) => s.undated || t.due), today, s.count) : [];
  const total = all?.filter((t) => s.undated || t.due).length ?? 0;
  /** "Today", "Tomorrow", "Yesterday", else "Mon, 21 Dec" (as src/lib/home-hub.ts dateLabel, in the person's words). */
  const dueLabel = (iso: string) => {
    const at = new Date(`${iso}T00:00:00Z`);
    const from = new Date(`${today}T00:00:00Z`);
    const diff = Math.round((at.getTime() - from.getTime()) / 86_400_000);
    if (diff === 0) return tt("day.today");
    if (diff === 1) return tt("day.tomorrow");
    if (diff === -1) return tt("day.yesterday");
    return formatDate(iso, loc, { locale: "en-GB", timeZone: "UTC" }, { weekday: "short", day: "numeric", month: "short", year: at.getUTCFullYear() === from.getUTCFullYear() ? undefined : "numeric" });
  };
  return (
    <Section title={th("builtin.tasks.name")} count={total}>
      {state && "error" in state ? (
        <Empty>{state.error}</Empty>
      ) : !all ? (
        <SkeletonText lines={4} className="py-2 text-base" gap="10px" />
      ) : !groups.length ? (
        <Empty>{tt("empty")}</Empty>
      ) : (
        <div className="flex flex-col gap-2 pb-2">
          {groups.map((g) => (
            <div key={g.key} className="flex flex-col">
              <h3 className={cx("pt-2 pb-0.5 text-xs font-medium", g.key === "overdue" ? "text-danger-ink" : "text-ink-3")}>
                {tt(`group.${g.key}`)} <span className="num font-normal">{g.tasks.length}</span>
              </h3>
              <ul>
                {g.tasks.map((t) => (
                  <li key={t.id} className="border-b border-line">
                    <Link href={`/p/${t.id}`} className={cx("group flex min-h-(--row-list) items-center gap-3 py-1.5", ROW_HOVER)}>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <Title>{t.title || th("untitled")}</Title>
                        <span className="truncate text-sm text-ink-3 @min-[560px]:hidden">{[t.status, t.tableTitle].filter(Boolean).join(" · ")}</span>
                      </span>
                      {t.status ? <span className="hidden shrink-0 text-sm text-ink-2 @min-[560px]:block">{t.status}</span> : null}
                      <span className="hidden w-32 shrink-0 truncate text-sm text-ink-3 @min-[560px]:block">{t.tableTitle}</span>
                      <span className={cx("num w-20 shrink-0 text-right text-sm", t.overdue ? "text-danger-ink" : "text-ink-2")}>{t.due ? dueLabel(t.due) : ""}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {total > s.count ? <p className="num text-sm text-ink-3">{tt("more", { count: total - s.count })}</p> : null}
        </div>
      )}
    </Section>
  );
}

export function TasksForm({ w, set }: Omit<Props<"tasks">, "data">) {
  const t = useTranslations("workspace.home.tasks");
  return (
    <>
      <Row label={t("count", { count: w.settings.count })}>
        <input type="range" min={3} max={20} value={w.settings.count} onChange={(e) => set({ count: Number(e.target.value) })} />
      </Row>
      <Check label={t("undated")} checked={w.settings.undated} onChange={(undated) => set({ undated })} />
    </>
  );
}

/* Today's meetings ---------------------------------------------------------------------------------------- */

const LIVE = new Set(["recording", "paused"]);

export function Meetings({ w, data }: Omit<Props<"meetings">, "set">) {
  const mounted = useMounted();
  const list = data.meetings;
  const th = useTranslations("workspace.home");
  const tm = useTranslations("workspace.home.meetings");
  const loc = useUserLocale();
  return (
    <Section
      title={th("builtin.meetings.name")}
      count={list?.length}
      action={
        <Link href="/meetings" className={HEADER_LINK}>
          {tm("all")}
        </Link>
      }
    >
      {!list ? (
        <SkeletonText lines={3} className="py-2 text-base" gap="10px" />
      ) : !list.length ? (
        <div className="flex flex-col items-start gap-2 py-3">
          <p className="text-sm text-ink-3">{tm("empty")}</p>
        </div>
      ) : (
        <ul>
          {list.slice(0, w.settings.count).map((m) => (
            <li key={m.id} className="border-b border-line">
              <Link href={`/meetings/${m.id}`} className={cx("group flex min-h-(--row-list) items-center gap-3 py-1.5", ROW_HOVER)}>
                <span className="num w-12 shrink-0 text-sm text-ink-3" suppressHydrationWarning>
                  {mounted ? formatTime(m.heldAt, loc, new Intl.DateTimeFormat().resolvedOptions()) : ""}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <Title>{m.title || tm("untitled")}</Title>
                  <span className="truncate text-sm text-ink-3">{[m.contextName, m.attendeeCount ? th("people", { count: m.attendeeCount }) : null].filter(Boolean).join(" · ") || m.typeName || ""}</span>
                </span>
                {LIVE.has(m.status) ? <span className="shrink-0 text-sm font-medium text-accent-text">{tm("live")}</span> : m.status === "scheduled" ? <span className="shrink-0 text-sm text-ink-2">{tm("upcoming")}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function MeetingsForm({ w, set }: Omit<Props<"meetings">, "data">) {
  const t = useTranslations("workspace.home.meetings");
  return (
    <Row label={t("count", { count: w.settings.count })}>
      <input type="range" min={3} max={15} value={w.settings.count} onChange={(e) => set({ count: Number(e.target.value) })} />
    </Row>
  );
}

/* Recently visited and Activity ------------------------------------------------------------------------------- */

type PageRow = { id: string; title: string; iconEmoji: string | null; kind?: string; teamspace: string | null; at: Date | null; who?: string | null };

function PageRows({ rows, empty }: { rows: PageRow[]; empty: string }) {
  const th = useTranslations("workspace.home");
  const ago = useAgo();
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <ul>
      {rows.map((p, i) => {
        const glyph = pageGlyph(p.iconEmoji, p.kind);
        return (
          <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
            <PageLink id={p.id} title={p.title} glyph={glyph} className={cx("group flex min-h-(--row-list) items-center gap-3 py-1.5", ROW_HOVER)}>
              {glyph}
              <span className="flex min-w-0 flex-1 flex-col">
                <Title>{p.title || th("untitled")}</Title>
                <span className="truncate text-sm text-ink-3">{[p.who, p.teamspace ?? th("myPages")].filter(Boolean).join(" · ")}</span>
              </span>
              <span className="num shrink-0 text-sm text-ink-3" suppressHydrationWarning>
                {p.at ? ago(p.at) : ""}
              </span>
            </PageLink>
          </li>
        );
      })}
    </ul>
  );
}

const inTeamspace = (filter: string | null, id: string | null) => !filter || (filter === "mine" ? !id : id === filter);

export function Visited({ w, data }: Omit<Props<"visited">, "set">) {
  const s = w.settings;
  const rows = data.visited.filter((p) => inTeamspace(s.teamspace, p.teamspaceId)).slice(0, s.count);
  const t = useTranslations("workspace.home");
  return (
    <Section title={t("builtin.visited.name")}>
      <PageRows rows={rows.map((p) => ({ ...p, at: p.visitedAt }))} empty={t("visitedEmpty")} />
    </Section>
  );
}

export function Activity({ w, data }: Omit<Props<"activity">, "set">) {
  const s = w.settings;
  const rows = data.recent.filter((p) => p.editorId && p.editorId !== data.meId && inTeamspace(s.teamspace, p.teamspaceId)).slice(0, s.count);
  const t = useTranslations("workspace.home");
  return (
    <Section title={t("builtin.activity.name")}>
      <PageRows rows={rows.map((p) => ({ ...p, at: p.lastEditedAt, who: p.editorName }))} empty={t("activityEmpty")} />
    </Section>
  );
}

export function CountTeamspaceForm({ w, data, set }: { w: Extract<Widget, { type: "visited" | "activity" }>; data: HomeData; set: (patch: Record<string, unknown>) => void }) {
  const s = w.settings;
  const t = useTranslations("workspace.home");
  return (
    <>
      <Row label={t("showPages", { count: s.count })}>
        <input type="range" min={3} max={15} value={s.count} onChange={(e) => set({ count: Number(e.target.value) })} />
      </Row>
      <Row label={t("teamspace")}>
        <select aria-label={t("teamspace")} value={s.teamspace ?? ""} onChange={(e) => set({ teamspace: e.target.value || null })} className={control}>
          {tsOptions(data, t("everywhere"), t("myPages")).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Row>
    </>
  );
}

/* Quick note ------------------------------------------------------------------------------------------------ */

/** First line is the title, the rest the body; saved as a new page in My pages. */
export function QuickNote() {
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ error?: string; id?: string }>({});
  const th = useTranslations("workspace.home");
  const t = useTranslations("workspace.home.note");
  const save = () =>
    start(async () => {
      const [first, ...rest] = text.trim().split("\n");
      const made = await createPage({ teamspaceId: null, title: first.slice(0, 200) });
      if (!made.ok) return setMsg({ error: made.error });
      const body = rest.join("\n").trim();
      if (body) {
        const r = await capture({ destId: made.data, text: body });
        if (!r.ok) return setMsg({ error: t("failed", { error: r.error }), id: made.data });
      }
      setText("");
      setMsg({ id: made.data });
    });
  return (
    <Section title={th("builtin.capture.name")}>
      <div className="flex flex-col gap-2 py-3">
        <textarea
          value={text}
          onChange={(e) => (setText(e.target.value), setMsg({}))}
          onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim() && !pending && save()}
          rows={4}
          maxLength={20_000}
          aria-label={th("builtin.capture.name")}
          placeholder={t("placeholder")}
          className={cx(fieldClass, "border-line-input min-h-24 resize-y px-2 py-1.5 text-base")}
        />
        <div className="flex items-center justify-between gap-3">
          <span role="status" className={cx("min-w-0 truncate text-sm", msg.error ? "text-danger-ink" : "text-ink-3")}>
            {msg.error ?? (msg.id ? t.rich("saved", { link: (c) => <Link href={`/p/${msg.id}`} className="text-ink-2 underline underline-offset-4">{c}</Link> }) : t("hint"))}
          </span>
          <Button size="sm" variant="primary" disabled={!text.trim() || pending} onClick={save}>
            {pending ? th("saving") : th("save")}
          </Button>
        </div>
      </div>
    </Section>
  );
}

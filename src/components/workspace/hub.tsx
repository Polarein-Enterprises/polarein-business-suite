"use client";

/*
 * The work-hub widgets (src/lib/home-layout.ts): the header with quick actions, My tasks, Today's meetings, Recently
 * visited, Activity and Quick note. Primitives (Section, rows, settings controls) come from widgets.tsx; Home.tsx frames them.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useContext, useEffect, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { createPage } from "@/server/actions";
import { capture } from "@/server/capture-actions";
import { loadMyTasks } from "@/server/component-actions";
import { createDatabase } from "@/server/database-actions";
import { Row } from "@/components/editor/components/Settings";
import { Button } from "@/components/ui/Button";
import { Kbd } from "@/components/ui/Kbd";
import { SkeletonText } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconMeetings, IconPage, IconPencil, IconPlus, IconSearch, IconTable } from "@/components/ui/icons";
import { fieldClass } from "@/components/ui/Input";
import type { Widget } from "@/lib/home-layout";
import { localToday, type Task } from "@/lib/components";
import { dateLabel, groupTasks } from "@/lib/home-hub";
import { PALETTE_EVENT, formatKeys, isMac } from "@/lib/shortcuts";
import { Check, Empty, FrameCtx, Glyph, HEADER_LINK, ROW_HOVER, Section, Title, ago, control, plural, tsOptions, useMounted, type HomeData, type Props } from "./widgets";
import { PageLink } from "./PageLink";

const pageGlyph = (emoji: string | null, kind?: string) => <Glyph emoji={emoji} fallback={kind === "database" ? <IconTable size={16} className="text-ink-3" /> : <IconPage size={16} className="text-ink-3" />} />;

/* Header ------------------------------------------------------------------------------------------------ */

export function Greeting({ w, data, toolbar }: Omit<Props<"greeting">, "set"> & { toolbar?: ReactNode }) {
  const f = useContext(FrameCtx);
  const router = useRouter();
  const mounted = useMounted();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const now = new Date();
  const hello = !mounted ? "Hello" : now.getHours() < 12 ? "Good morning" : now.getHours() < 18 ? "Good afternoon" : "Good evening";
  const first = data.meName.split(/\s+/)[0];
  const { counts } = data;
  const make = (fn: () => ReturnType<typeof createPage>) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      router.push(`/p/${r.data}`);
    });
  const title = w.settings.title || `${hello}${first ? `, ${first}` : ""}`;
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
            {mounted ? now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) : " "}
            {w.settings.showStats ? (
              <>
                {" · "}
                <span className="text-ink-2">{data.workspaceName}</span> · {plural(counts.teamspaces, "teamspace")} · {plural(counts.pages, "page")} · {counts.people} {counts.people === 1 ? "person" : "people"}
              </>
            ) : null}
          </p>
        </div>
        {f ? f.controls : toolbar}
      </div>
      {w.settings.actions ? (
        <div className="flex flex-wrap items-center gap-2" aria-busy={pending}>
          <Button size="md" variant="primary" icon={<IconPlus size={14} />} disabled={pending} onClick={() => make(() => createPage({ teamspaceId: null }))}>
            New page
          </Button>
          <Button size="md" variant="secondary" icon={<IconTable size={14} />} disabled={pending} onClick={() => make(() => createDatabase({ teamspaceId: null, template: "blank" }))}>
            New table
          </Button>
          <Button size="md" variant="secondary" asChild>
            <Link href="/meetings">
              <IconMeetings size={14} />
              Start meeting
            </Link>
          </Button>
          <Button size="md" variant="secondary" asChild>
            <Link href="/capture">
              <IconPencil size={14} />
              Capture
            </Link>
          </Button>
          <Button size="md" variant="secondary" icon={<IconSearch size={14} />} onClick={() => window.dispatchEvent(new Event(PALETTE_EVENT))}>
            Search
            <Kbd suppressHydrationWarning className="max-md:hidden!">{formatKeys("Mod+K", mounted && isMac())}</Kbd>
          </Button>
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
  return (
    <Section title="My tasks" count={total}>
      {state && "error" in state ? (
        <Empty>{state.error}</Empty>
      ) : !all ? (
        <SkeletonText lines={4} className="py-2 text-base" gap="10px" />
      ) : !groups.length ? (
        <Empty>Nothing open is assigned to you. Tasks show here when a table has a Person and a Status column and you are the Person.</Empty>
      ) : (
        <div className="flex flex-col gap-2 pb-2">
          {groups.map((g) => (
            <div key={g.key} className="flex flex-col">
              <h3 className={cx("pt-2 pb-0.5 text-xs font-medium", g.key === "overdue" ? "text-danger-ink" : "text-ink-3")}>
                {g.label} <span className="num font-normal">{g.tasks.length}</span>
              </h3>
              <ul>
                {g.tasks.map((t) => (
                  <li key={t.id} className="border-b border-line">
                    <Link href={`/p/${t.id}`} className={cx("group flex min-h-(--row-list) items-center gap-3 py-1.5", ROW_HOVER)}>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <Title>{t.title || "Untitled"}</Title>
                        <span className="truncate text-sm text-ink-3 @min-[560px]:hidden">{[t.status, t.tableTitle].filter(Boolean).join(" · ")}</span>
                      </span>
                      {t.status ? <span className="hidden shrink-0 text-sm text-ink-2 @min-[560px]:block">{t.status}</span> : null}
                      <span className="hidden w-32 shrink-0 truncate text-sm text-ink-3 @min-[560px]:block">{t.tableTitle}</span>
                      <span className={cx("num w-20 shrink-0 text-right text-sm", t.overdue ? "text-danger-ink" : "text-ink-2")}>{t.due ? dateLabel(t.due, today!) : ""}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {total > s.count ? <p className="num text-sm text-ink-3">{total - s.count} more</p> : null}
        </div>
      )}
    </Section>
  );
}

export function TasksForm({ w, set }: Omit<Props<"tasks">, "data">) {
  return (
    <>
      <Row label={`Show ${w.settings.count} tasks`}>
        <input type="range" min={3} max={20} value={w.settings.count} onChange={(e) => set({ count: Number(e.target.value) })} />
      </Row>
      <Check label="Include tasks with no due date" checked={w.settings.undated} onChange={(undated) => set({ undated })} />
    </>
  );
}

/* Today's meetings ---------------------------------------------------------------------------------------- */

const LIVE = new Set(["recording", "paused"]);

export function Meetings({ w, data }: Omit<Props<"meetings">, "set">) {
  const mounted = useMounted();
  const list = data.meetings;
  return (
    <Section
      title="Today's meetings"
      count={list?.length}
      action={
        <Link href="/meetings" className={HEADER_LINK}>
          All meetings
        </Link>
      }
    >
      {!list ? (
        <SkeletonText lines={3} className="py-2 text-base" gap="10px" />
      ) : !list.length ? (
        <div className="flex flex-col items-start gap-2 py-3">
          <p className="text-sm text-ink-3">Nothing on today. Record or schedule one and it shows here with its join link.</p>
          <Link href="/meetings" className="text-sm font-medium text-accent-ink hover:underline hover:underline-offset-4">
            Open Meetings
          </Link>
        </div>
      ) : (
        <ul>
          {list.slice(0, w.settings.count).map((m) => (
            <li key={m.id} className="border-b border-line">
              <Link href={`/meetings/${m.id}`} className={cx("group flex min-h-(--row-list) items-center gap-3 py-1.5", ROW_HOVER)}>
                <span className="num w-12 shrink-0 text-sm text-ink-3" suppressHydrationWarning>
                  {mounted ? new Date(m.heldAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : ""}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <Title>{m.title || "Untitled meeting"}</Title>
                  <span className="truncate text-sm text-ink-3">{[m.contextName, m.attendeeCount ? plural(m.attendeeCount, "person") : null].filter(Boolean).join(" · ") || m.typeName || ""}</span>
                </span>
                {LIVE.has(m.status) ? <span className="shrink-0 text-sm font-medium text-accent-ink">Live</span> : m.status === "scheduled" ? <span className="shrink-0 text-sm text-ink-2">Upcoming</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function MeetingsForm({ w, set }: Omit<Props<"meetings">, "data">) {
  return (
    <Row label={`Show ${w.settings.count} meetings`}>
      <input type="range" min={3} max={15} value={w.settings.count} onChange={(e) => set({ count: Number(e.target.value) })} />
    </Row>
  );
}

/* Recently visited and Activity ------------------------------------------------------------------------------- */

type PageRow = { id: string; title: string; iconEmoji: string | null; kind?: string; teamspace: string | null; at: Date | null; who?: string | null };

function PageRows({ rows, empty }: { rows: PageRow[]; empty: string }) {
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
                <Title>{p.title || "Untitled"}</Title>
                <span className="truncate text-sm text-ink-3">{[p.who, p.teamspace ?? "My pages"].filter(Boolean).join(" · ")}</span>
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
  return (
    <Section title="Recently visited">
      <PageRows rows={rows.map((p) => ({ ...p, at: p.visitedAt }))} empty="Pages you open show up here, newest first." />
    </Section>
  );
}

export function Activity({ w, data }: Omit<Props<"activity">, "set">) {
  const s = w.settings;
  const rows = data.recent.filter((p) => p.editorId && p.editorId !== data.meId && inTeamspace(s.teamspace, p.teamspaceId)).slice(0, s.count);
  return (
    <Section title="Activity">
      <PageRows rows={rows.map((p) => ({ ...p, at: p.lastEditedAt, who: p.editorName }))} empty="When others edit pages you can see, it shows here." />
    </Section>
  );
}

export function CountTeamspaceForm({ w, data, set }: { w: Extract<Widget, { type: "visited" | "activity" }>; data: HomeData; set: (patch: Record<string, unknown>) => void }) {
  const s = w.settings;
  return (
    <>
      <Row label={`Show ${s.count} pages`}>
        <input type="range" min={3} max={15} value={s.count} onChange={(e) => set({ count: Number(e.target.value) })} />
      </Row>
      <Row label="Teamspace">
        <select aria-label="Teamspace" value={s.teamspace ?? ""} onChange={(e) => set({ teamspace: e.target.value || null })} className={control}>
          {tsOptions(data, "My pages").map(([v, l]) => (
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
  const save = () =>
    start(async () => {
      const [first, ...rest] = text.trim().split("\n");
      const made = await createPage({ teamspaceId: null, title: first.slice(0, 200) });
      if (!made.ok) return setMsg({ error: made.error });
      const body = rest.join("\n").trim();
      if (body) {
        const r = await capture({ destId: made.data, text: body });
        if (!r.ok) return setMsg({ error: `Page made, but the text didn't save: ${r.error}`, id: made.data });
      }
      setText("");
      setMsg({ id: made.data });
    });
  return (
    <Section title="Quick note">
      <div className="flex flex-col gap-2 py-3">
        <textarea
          value={text}
          onChange={(e) => (setText(e.target.value), setMsg({}))}
          onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim() && !pending && save()}
          rows={4}
          maxLength={20_000}
          aria-label="Quick note"
          placeholder="Jot something down. The first line becomes the title."
          className={cx(fieldClass, "border-line-input min-h-24 resize-y px-2 py-1.5 text-base")}
        />
        <div className="flex items-center justify-between gap-3">
          <span role="status" className={cx("min-w-0 truncate text-sm", msg.error ? "text-danger-ink" : "text-ink-3")}>
            {msg.error ?? (msg.id ? <>Saved to My pages. <Link href={`/p/${msg.id}`} className="text-ink-2 underline underline-offset-4">Open</Link></> : "Saves as a page in My pages.")}
          </span>
          <Button size="sm" variant="primary" disabled={!text.trim() || pending} onClick={save}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </Section>
  );
}

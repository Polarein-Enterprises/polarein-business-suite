"use client";

/*
 * The Workspace home's widgets (src/lib/home-layout.ts): each one's body and its settings form. Home.tsx frames them
 * (drag handle, width, show/hide, settings) and saves the layout. Page components reuse the editor's own views and
 * settings (src/components/editor/components), loaded only when one is on the home.
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useId, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { markNotificationsRead } from "@/server/inbox-actions";
import { createPageFromTemplate } from "@/server/page-tools";
import type { HomeExtras, WorkspaceHome } from "@/server/workspace";
import { Row, Segmented, Select, Settings as ComponentSettings } from "@/components/editor/components/Settings";
import { MemberList } from "@/components/people/MemberList";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { fieldClass, selectClass, checkClass } from "@/components/ui/Input";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { SkeletonText } from "@/components/ui/Skeleton";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { IconPage, IconTable, IconTemplate, IconWorkspace } from "@/components/ui/icons";
import { NewPage } from "./NewPage";
import { PageLink } from "./PageLink";
import { CATALOGUE, parseConfig, stringifyConfig } from "@/lib/components";
import { MEMBER_SORTS, RECENT_KINDS, TS_META, TS_SORTS, TS_STATUSES, TS_VIEWS, type Widget, type WidgetSettings } from "@/lib/home-layout";
import { inboxHref, inboxSentence } from "@/lib/inbox";
import { formatDate, formatRelative, type UserLocale } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";

export type TsRow = HomeExtras["teamspaces"][number];
export type HomeData = Omit<WorkspaceHome, "teamspaces"> &
  Omit<HomeExtras, "teamspaces" | "shared" | "meetings"> & {
    meId: string;
    meName: string;
    /** null: not loaded (no visible Meetings widget when the page loaded). */
    meetings: HomeExtras["meetings"];
    /** Mine, in sidebar order: the Members list's "Add to teamspace" menu and the filters. */
    myTeamspaces: WorkspaceHome["teamspaces"];
    /** Mine first (sidebar order), then open ones I'm not in and my archived ones. */
    teamspaces: TsRow[];
    /** null: not loaded (no visible Shared widget when the page loaded). */
    shared: HomeExtras["shared"] | null;
  };
export type Props<T extends Widget["type"]> = { w: Extract<Widget, { type: T }>; data: HomeData; set: (patch: Partial<WidgetSettings<T>>) => void };

/** Edit mode: the drag handle beside a widget's title and its controls in place of its own action. Set by Home.tsx. */
export const FrameCtx = createContext<{ grip: ReactNode; controls: ReactNode } | null>(null);

/** "3 hours ago" for a last-edited time, or "Never". */
export function useAgo() {
  const t = useTranslations("workspace.home");
  const loc = useUserLocale();
  return (d: Date | null) => (d ? formatRelative(d, loc, Date.now()) : t("never"));
}
export const control = selectClass;
const check = checkClass;
/** A list row's hover fill, bled 8 px past the column so the glyphs stay on the column's edge. */
export const ROW_HOVER = "-mx-2 rounded-sm px-2 transition-colors hover:bg-hover";
/** A quiet text link in a section header ("Open Inbox"). */
export const HEADER_LINK = "-mr-2 inline-flex h-7 items-center rounded-sm px-2 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink";

/** True after hydration: what depends on the clock or the time zone renders then, so server and client agree. */
export function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}

export function Section({ title, count, action, children }: { title: string; count?: number | string; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  const f = useContext(FrameCtx);
  return (
    <section aria-labelledby={id} className="flex h-full min-w-0 flex-col rounded-md border border-line bg-surface-raised">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line px-4">
        <h2 id={id} className="flex min-w-0 items-center gap-2 text-md font-semibold text-ink">
          {f?.grip}
          <span className="truncate">{title}</span>
          {count ? <span className="num text-sm font-normal text-ink-3">{count}</span> : null}
        </h2>
        {f ? f.controls : <span className="-mr-2 flex items-center">{action}</span>}
      </div>
      <div className="min-w-0 flex-1 px-4 py-1 [&_li:last-child]:border-b-0">{children}</div>
    </section>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="py-3 text-sm text-ink-3">{children}</p>;

export function Glyph({ emoji, fallback }: { emoji: string | null; fallback: ReactNode }) {
  return <span className="flex w-5 shrink-0 justify-center text-base leading-none">{emoji ?? fallback}</span>;
}

export function Title({ children }: { children: ReactNode }) {
  return (
    <span className="truncate text-md font-medium text-ink">
      <span className="link-slide">{children}</span>
    </span>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex h-7 items-center gap-2 text-base text-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className={check} />
      {label}
    </label>
  );
}

export const toggle = <T extends string>(list: T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
export const tsOptions = (data: HomeData, everywhere: string, mine?: string): [string, string][] => [["", everywhere], ...(mine ? [["mine", mine] as [string, string]] : []), ...data.myTeamspaces.map((t) => [t.id, t.name] as [string, string])];

export function GreetingForm({ w, set }: Omit<Props<"greeting">, "data">) {
  const t = useTranslations("workspace.home.greetingForm");
  return (
    <>
      <Row label={t("title")}>
        <input value={w.settings.title} placeholder={t("placeholder")} maxLength={80} onChange={(e) => set({ title: e.target.value })} className={control} />
      </Row>
      <Check label={t("stats")} checked={w.settings.showStats} onChange={(showStats) => set({ showStats })} />
      <Check label={t("actions")} checked={w.settings.actions} onChange={(actions) => set({ actions })} />
    </>
  );
}

/* Teamspaces ------------------------------------------------------------------------------------------ */

/** Column widths once the widget is 700 px wide; the name takes the rest. */
const TS_COL: Record<string, string> = { status: "88px", progress: "120px", members: "72px", pages: "56px", lastEdited: "112px" };
const RIGHT = new Set(["members", "pages", "lastEdited"]);

function shownTeamspaces(rows: TsRow[], s: WidgetSettings<"teamspaces">) {
  const list = rows.filter((t) => (!s.mine || t.isMember) && (s.archived || !t.archived) && (!s.status.length || s.status.includes(t.status)));
  const time = (t: TsRow) => t.lastEditedAt?.getTime() ?? -Infinity;
  if (s.sort === "name") return [...list].sort((a, b) => a.name.localeCompare(b.name));
  if (s.sort === "lastEdited") return [...list].sort((a, b) => time(b) - time(a));
  if (s.sort === "progress") return [...list].sort((a, b) => (b.showProgress && b.progress !== null ? b.progress : -1) - (a.showProgress && a.progress !== null ? a.progress : -1));
  return list;
}

/** The one-line summary of a teamspace: the chosen fields, then "Archived" and "Not a member". */
function useTsMeta() {
  const th = useTranslations("workspace.home");
  const tw = useTranslations("workspace.home.teamspacesWidget");
  const ago = useAgo();
  return (t: TsRow, meta: string[]) => {
    const progress = t.progress === null || !t.showProgress ? null : `${t.progress}%`;
    const parts: Record<string, string | null> = { status: th(`options.status.${t.status}`), progress, members: th("members", { count: t.memberCount }), pages: th("pages", { count: t.pageCount }), lastEdited: ago(t.lastEditedAt) };
    return [...meta.map((m) => parts[m] ?? null), t.archived ? tw("archived") : null, t.isMember ? null : tw("notMember")].filter(Boolean).join(" · ");
  };
}

const TsGlyph = ({ t }: { t: TsRow }) => (
  <span className="flex w-5 shrink-0 justify-center">
    <TeamspaceIcon emoji={t.iconEmoji} url={t.iconUrl} size={18} fallback={<IconWorkspace size={16} className="text-ink-3" />} />
  </span>
);

export function Teamspaces({ w, data }: Omit<Props<"teamspaces">, "set">) {
  const s = w.settings;
  const rows = shownTeamspaces(data.teamspaces, s);
  const cols = s.meta.filter((m) => m !== "description");
  const desc = s.meta.includes("description");
  const showProgress = (t: TsRow) => s.meta.includes("progress") && t.showProgress && t.progress !== null;
  const th = useTranslations("workspace.home");
  const tw = useTranslations("workspace.home.teamspacesWidget");
  const tsMeta = useTsMeta();
  const ago = useAgo();
  return (
    <Section
      title={th("builtin.teamspaces.name")}
      count={rows.length}
    >
      {!rows.length ? (
        <Empty>{data.teamspaces.length ? tw("noMatch") : tw("none")}</Empty>
      ) : s.view === "cards" ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 pt-3">
          {rows.map((t, i) => (
            <li key={t.id} className="enter" style={{ "--i": i } as CSSProperties}>
              <TeamspaceDropTarget teamspaceId={t.isMember ? t.id : null} pages={t.isMember} name={t.name} className="h-full rounded-md">
                <Link href={`/t/${t.id}`} className="group flex h-full flex-col gap-2 rounded-md border border-line p-3 lift hover:bg-hover">
                  <span className="flex min-w-0 items-center gap-3">
                    <TsGlyph t={t} />
                    <Title>{t.name}</Title>
                  </span>
                  {desc && t.description ? <span className="line-clamp-2 text-sm text-ink-2">{t.description}</span> : null}
                  <span className="num mt-auto text-sm text-ink-3" suppressHydrationWarning>
                    {tsMeta(t, cols)}
                  </span>
                  {showProgress(t) ? <ProgressBar percent={t.progress} label={tw("progress", { name: t.name })} thin /> : null}
                </Link>
              </TeamspaceDropTarget>
            </li>
          ))}
        </ul>
      ) : s.view === "compact" ? (
        <ul className="">
          {rows.map((t, i) => (
            <li key={t.id} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
              <TeamspaceDropTarget teamspaceId={t.isMember ? t.id : null} pages={t.isMember} name={t.name}>
                <Link href={`/t/${t.id}`} className={cx("group flex min-h-9 items-center gap-3 py-1", ROW_HOVER)}>
                  <TsGlyph t={t} />
                  <Title>{t.name}</Title>
                  <span className="num ml-auto truncate pl-3 text-sm text-ink-3" suppressHydrationWarning>
                    {tsMeta(t, cols)}
                  </span>
                </Link>
              </TeamspaceDropTarget>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div
            aria-hidden
            style={{ "--ts-cols": ["minmax(0,1fr)", ...cols.map((c) => TS_COL[c])].join(" ") } as CSSProperties}
            className="hidden h-8 items-center gap-x-4 text-xs text-ink-3 @min-[700px]:grid @min-[700px]:grid-cols-(--ts-cols)"
          >
            <span className="pl-8">{th("teamspace")}</span>
            {cols.map((c) => (
              <span key={c} className={cx(RIGHT.has(c) && "text-right")}>
                {th(`options.meta.${c}`)}
              </span>
            ))}
          </div>
          <ul className="">
            {rows.map((t, i) => (
              <li key={t.id} className="enter border-b border-line" style={{ "--i": i, "--ts-cols": ["minmax(0,1fr)", ...cols.map((c) => TS_COL[c])].join(" ") } as CSSProperties}>
                <TeamspaceDropTarget teamspaceId={t.isMember ? t.id : null} pages={t.isMember} name={t.name}>
                  <Link href={`/t/${t.id}`} className={cx(ROW_HOVER, "group flex min-h-[calc(var(--row-list)+12px)] flex-col justify-center gap-0.5 py-2 @min-[700px]:grid @min-[700px]:grid-cols-(--ts-cols) @min-[700px]:items-center @min-[700px]:gap-x-4")}>
                    <span className="flex min-w-0 items-center gap-3">
                      <TsGlyph t={t} />
                      <span className="flex min-w-0 flex-col">
                        <Title>{t.name}</Title>
                        {desc && t.description ? <span className="hidden truncate text-sm text-ink-3 @min-[700px]:block">{t.description}</span> : null}
                        {t.archived || !t.isMember ? <span className="hidden text-sm text-ink-3 @min-[700px]:block">{t.archived ? tw("archived") : tw("notMember")}</span> : null}
                        <span className="num text-sm text-ink-3 @min-[700px]:hidden" suppressHydrationWarning>
                          {tsMeta(t, cols)}
                        </span>
                        {showProgress(t) ? <ProgressBar percent={t.progress} label={tw("progress", { name: t.name })} thin className="mt-1 w-24 @min-[700px]:hidden" /> : null}
                      </span>
                    </span>
                    {cols.map((c) =>
                      c === "status" ? (
                        <span key={c} className="hidden text-sm text-ink-2 @min-[700px]:block">
                          {th(`options.status.${t.status}`)}
                        </span>
                      ) : c === "progress" ? (
                        <span key={c} className="hidden @min-[700px]:block">
                          {!t.showProgress ? null : t.progress === null ? (
                            <span className="text-sm text-ink-3">–</span>
                          ) : (
                            <span className="flex items-center gap-2">
                              <ProgressBar percent={t.progress} label={tw("progress", { name: t.name })} className="w-16" />
                              <span className="num text-sm text-ink-2">{t.progress}%</span>
                            </span>
                          )}
                        </span>
                      ) : (
                        <span key={c} className={cx("num hidden truncate text-right text-sm @min-[700px]:block", c === "lastEdited" ? "text-ink-3" : "text-ink-2")} suppressHydrationWarning>
                          {c === "members" ? t.memberCount : c === "pages" ? t.pageCount : ago(t.lastEditedAt)}
                        </span>
                      ),
                    )}
                  </Link>
                </TeamspaceDropTarget>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

export function TeamspacesForm({ w, set }: Omit<Props<"teamspaces">, "data">) {
  const s = w.settings;
  const th = useTranslations("workspace.home");
  const tw = useTranslations("workspace.home.teamspacesWidget");
  return (
    <>
      <Row label={tw("view")}>
        <Segmented label={tw("view")} value={s.view} onChange={(view) => set({ view })} options={TS_VIEWS.map(([v]) => [v, th(`options.view.${v}`)])} />
      </Row>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-xs font-medium text-ink-3">{tw("show")}</legend>
        {TS_META.map(([v]) => (
          <Check key={v} label={th(`options.meta.${v}`)} checked={s.meta.includes(v)} onChange={(on) => set({ meta: TS_META.map(([m]) => m).filter((m) => (m === v ? on : s.meta.includes(m))) })} />
        ))}
      </fieldset>
      <Row label={tw("sort")}>
        <Select label={tw("sort")} value={s.sort} onChange={(v) => set({ sort: v as typeof s.sort })} options={TS_SORTS.map(([v]) => [v, th(`options.tsSort.${v}`)])} />
      </Row>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-xs font-medium text-ink-3">{tw("status")}</legend>
        {TS_STATUSES.map((v) => (
          <Check key={v} label={th(`options.status.${v}`)} checked={s.status.includes(v)} onChange={(on) => set({ status: toggle(s.status, v, on) })} />
        ))}
      </fieldset>
      <Check label={tw("onlyMine")} checked={s.mine} onChange={(mine) => set({ mine })} />
      <Check label={tw("showArchived")} checked={s.archived} onChange={(archived) => set({ archived })} />
    </>
  );
}

/* Recently edited --------------------------------------------------------------------------------------- */

type RecentRow = HomeData["recent"][number];

/** The calendar day `d` falls on, as a count, in the chosen time zone or else the browser's. */
function dayIndex(d: Date, loc: UserLocale) {
  const day = loc.timeZone ? formatDate(d, { language: "en", timeZone: loc.timeZone }, { locale: "en-CA", timeZone: loc.timeZone }, { year: "numeric", month: "2-digit", day: "2-digit" }) : d.toDateString();
  return Date.parse(day) / 86_400_000;
}

function dayOf(d: Date, today: Date, loc: UserLocale, words: { today: string; yesterday: string }) {
  const days = Math.round(dayIndex(today, loc) - dayIndex(d, loc));
  if (days === 0) return words.today;
  if (days === 1) return words.yesterday;
  return formatDate(d, loc, new Intl.DateTimeFormat().resolvedOptions(), { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function RecentRows({ rows }: { rows: RecentRow[] }) {
  const th = useTranslations("workspace.home");
  const ago = useAgo();
  return (
    <ul className="">
      {rows.map((p, i) => {
        const glyph = <Glyph emoji={p.iconEmoji} fallback={p.kind === "database" ? <IconTable size={16} className="text-ink-3" /> : <IconPage size={16} className="text-ink-3" />} />;
        return (
          <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
            <PageLink id={p.id} title={p.title} glyph={glyph} className="group -mx-2 flex min-h-(--row-list) flex-col rounded-sm px-2 transition-colors hover:bg-hover justify-center gap-0.5 py-2 @min-[700px]:grid @min-[700px]:grid-cols-[minmax(0,1fr)_minmax(0,240px)_112px] @min-[700px]:items-center @min-[700px]:gap-x-4">
              <span className="flex min-w-0 items-center gap-3">
                {glyph}
                <span className="flex min-w-0 flex-col">
                  <Title>{p.title || th("untitled")}</Title>
                  <span className="num truncate text-sm text-ink-3 @min-[700px]:hidden" suppressHydrationWarning>
                    {p.teamspace ?? th("myPages")} · {ago(p.lastEditedAt)}
                  </span>
                </span>
              </span>
              <span className="hidden truncate text-sm text-ink-2 @min-[700px]:block">{p.teamspace ?? th("myPages")}</span>
              <span className="num hidden truncate text-right text-sm text-ink-3 @min-[700px]:block" suppressHydrationWarning>
                {ago(p.lastEditedAt)}
              </span>
            </PageLink>
          </li>
        );
      })}
    </ul>
  );
}

export function Recent({ w, data }: Omit<Props<"recent">, "set">) {
  const s = w.settings;
  const mounted = useMounted();
  const th = useTranslations("workspace.home");
  const tr = useTranslations("workspace.home.recent");
  const loc = useUserLocale();
  const rows = data.recent
    .filter((p) => (s.kind === "all" || (s.kind === "tables") === (p.kind === "database")) && (!s.teamspace || (s.teamspace === "mine" ? !p.teamspaceId : p.teamspaceId === s.teamspace)))
    .slice(0, s.count);
  const groups: [string, RecentRow[]][] = [];
  if (s.groupByDay && mounted) {
    const today = new Date();
    for (const p of rows) {
      const day = dayOf(p.lastEditedAt!, today, loc, { today: tr("today"), yesterday: tr("yesterday") });
      if (groups.at(-1)?.[0] === day) groups.at(-1)![1].push(p);
      else groups.push([day, [p]]);
    }
  }
  return (
    <Section title={th("builtin.recent.name")}>
      {!rows.length ? (
        <Empty>{data.recent.length ? tr("noMatch") : tr("none")}</Empty>
      ) : groups.length ? (
        <div className="flex flex-col gap-4">
          {groups.map(([day, list]) => (
            <div key={day} className="flex flex-col">
              <h3 className="pb-1 text-xs font-medium text-ink-3">{day}</h3>
              <RecentRows rows={list} />
            </div>
          ))}
        </div>
      ) : (
        <RecentRows rows={rows} />
      )}
    </Section>
  );
}

export function RecentForm({ w, data, set }: Props<"recent">) {
  const s = w.settings;
  const th = useTranslations("workspace.home");
  const tr = useTranslations("workspace.home.recent");
  return (
    <>
      <Row label={th("showPages", { count: s.count })}>
        <input type="range" min={5} max={25} value={s.count} onChange={(e) => set({ count: Number(e.target.value) })} />
      </Row>
      <Row label={tr("kind")}>
        <Segmented label={tr("kind")} value={s.kind} onChange={(kind) => set({ kind })} options={RECENT_KINDS.map(([v]) => [v, th(`options.kind.${v}`)])} />
      </Row>
      <Row label={th("teamspace")}>
        <Select label={th("teamspace")} value={s.teamspace ?? ""} onChange={(v) => set({ teamspace: v || null })} options={tsOptions(data, th("everywhere"), th("myPages"))} />
      </Row>
      <Check label={tr("groupByDay")} checked={s.groupByDay} onChange={(groupByDay) => set({ groupByDay })} />
    </>
  );
}

/* Members ------------------------------------------------------------------------------------------------ */

const ROLE_RANK: Record<string, number> = { owner: 0, member: 1, viewer: 2, guest: 3 };

export function Members({ w, data }: Omit<Props<"members">, "set">) {
  const s = w.settings;
  // Role: in the chosen teamspace, else the highest one across my teamspaces.
  const rank = new Map<string, number>();
  for (const m of data.memberships) if (!s.teamspace || m.teamspaceId === s.teamspace) rank.set(m.userId, Math.min(rank.get(m.userId) ?? 9, ROLE_RANK[m.role] ?? 9));
  let people = s.teamspace ? data.people.filter((p) => rank.has(p.id)) : data.people;
  if (s.sort === "role") people = [...people].sort((a, b) => (rank.get(a.id) ?? 9) - (rank.get(b.id) ?? 9));
  if (s.sort === "title") people = [...people].sort((a, b) => (a.jobTitle ?? "￿").localeCompare(b.jobTitle ?? "￿"));
  const th = useTranslations("workspace.home");
  const tm = useTranslations("workspace.home.membersWidget");
  return (
    <Section title={th("builtin.members.name")} count={people.length}>
      {people.length ? <MemberList people={people} teamspaces={data.myTeamspaces} meId={data.meId} compact={s.compact} /> : <Empty>{tm("none")}</Empty>}
    </Section>
  );
}

export function MembersForm({ w, data, set }: Props<"members">) {
  const s = w.settings;
  const th = useTranslations("workspace.home");
  const tm = useTranslations("workspace.home.membersWidget");
  return (
    <>
      <Row label={tm("sort")}>
        <Select label={tm("sort")} value={s.sort} onChange={(v) => set({ sort: v as typeof s.sort })} options={MEMBER_SORTS.map(([v]) => [v, th(`options.memberSort.${v}`)])} />
      </Row>
      <Row label={th("teamspace")}>
        <Select label={th("teamspace")} value={s.teamspace ?? ""} onChange={(v) => set({ teamspace: v || null })} options={tsOptions(data, th("everywhere"))} />
      </Row>
      <Row label={tm("rows")}>
        <Segmented label={tm("rows")} value={s.compact ? "compact" : "detailed"} onChange={(v) => set({ compact: v === "compact" })} options={[["detailed", tm("detailed")], ["compact", tm("compact")]]} />
      </Row>
    </>
  );
}

/* Page lists: Favorites, My pages, Shared with me ------------------------------------------------------- */

function PageList({ rows, empty }: { rows: { id: string; title: string; iconEmoji: string | null; lastEditedAt?: Date | null }[]; empty: string }) {
  const th = useTranslations("workspace.home");
  const ago = useAgo();
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <ul className="">
      {rows.map((p, i) => {
        const glyph = <Glyph emoji={p.iconEmoji} fallback={<IconPage size={16} className="text-ink-3" />} />;
        return (
          <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
            <PageLink id={p.id} title={p.title} glyph={glyph} className={cx("group grid min-h-(--row-list) grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-2", ROW_HOVER)}>
              <span className="flex min-w-0 items-center gap-3">
                {glyph}
                <Title>{p.title || th("untitled")}</Title>
              </span>
              {p.lastEditedAt !== undefined ? (
                <span className="num text-right text-sm text-ink-3" suppressHydrationWarning>
                  {ago(p.lastEditedAt)}
                </span>
              ) : null}
            </PageLink>
          </li>
        );
      })}
    </ul>
  );
}

export function Favorites({ data }: { data: HomeData }) {
  const th = useTranslations("workspace.home");
  return (
    <Section title={th("builtin.favorites.name")} count={data.favorites.length}>
      <PageList rows={data.favorites} empty={th("lists.favorites")} />
    </Section>
  );
}

export function MyPages({ data }: { data: HomeData }) {
  const th = useTranslations("workspace.home");
  return (
    <Section title={th("builtin.mypages.name")} count={data.myPages.length} action={<NewPage />}>
      <PageList rows={data.myPages} empty={th("lists.myPages")} />
    </Section>
  );
}

export function Shared({ data }: { data: HomeData }) {
  const th = useTranslations("workspace.home");
  return (
    <Section title={th("builtin.shared.name")} count={data.shared?.length}>
      {data.shared ? <PageList rows={data.shared} empty={th("lists.shared")} /> : <SkeletonText lines={2} className="py-3 text-sm" />}
    </Section>
  );
}

/* Inbox --------------------------------------------------------------------------------------------------- */

/** The Inbox page's sentence (src/lib/inbox.ts), on one line. */
function InboxLine({ n }: { n: HomeData["inbox"]["latest"][number] }) {
  const s = inboxSentence(n, useTranslations("events"));
  const th = useTranslations("workspace.home");
  return (
    <>
      {s.actor ? <span className="font-medium text-ink">{s.actor} </span> : null}
      {s.verb}
      {s.page ? <span className="font-medium text-ink"> {n.pageTitle || th("untitled")}</span> : null}
    </>
  );
}

export function Inbox({ data }: { data: HomeData }) {
  const { unread, latest } = data.inbox;
  const th = useTranslations("workspace.home");
  const ti = useTranslations("workspace.home.inbox");
  const loc = useUserLocale();
  return (
    <Section
      title={th("builtin.inbox.name")}
      count={unread > 99 ? "99+" : unread}
      action={
        <Link href="/inbox" className={HEADER_LINK}>
          {ti("open")}
        </Link>
      }
    >
      {!latest.length ? (
        <Empty>{ti("none")}</Empty>
      ) : (
        <>
          <p className="num pb-2 text-sm text-ink-3">{unread > 99 ? ti("unreadMany") : unread ? ti("unread", { count: unread }) : ti("allRead")}</p>
          <ul className="">
            {latest.map((n) => (
              <li key={n.id} className="border-b border-line">
                <Link href={inboxHref(n)} onClick={() => void (n.readAt ? null : markNotificationsRead([n.id]))} className={cx("group flex min-h-(--row-list) items-center gap-3 py-2", ROW_HOVER)}>
                  <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-accent")} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm text-ink-2">
                      <InboxLine n={n} />
                    </span>
                    <span className="num text-xs text-ink-3" suppressHydrationWarning>
                      {formatRelative(n.createdAt, loc, Date.now())}
                      {n.readAt ? "" : ti("unreadMark")}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

/* Templates ------------------------------------------------------------------------------------------------ */

export function Templates({ data }: { data: HomeData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const th = useTranslations("workspace.home");
  const tt = useTranslations("workspace.home.templates");
  return (
    <Section
      title={th("builtin.templates.name")}
      action={
        <Link href="/templates" className={HEADER_LINK}>
          {tt("all")}
        </Link>
      }
    >
      <ul className="" aria-busy={pending}>
        {data.templates.slice(0, 8).map((t) => (
          <li key={t.id} className="border-b border-line">
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  setError(undefined);
                  const r = await createPageFromTemplate({ teamspaceId: null, template: t.id });
                  if (!r.ok) return setError(r.error);
                  router.push(`/p/${r.data}`);
                })
              }
              className={cx("group flex min-h-(--row-list) w-[calc(100%+16px)] items-center gap-3 py-2 text-left disabled:opacity-60", ROW_HOVER)}
            >
              <Glyph emoji={t.icon} fallback={<IconTemplate size={16} className="text-ink-3" />} />
              <Title>{t.name}</Title>
              <span className="ml-auto text-sm text-ink-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">{th("newPage")}</span>
            </button>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="pt-2 text-sm text-danger-ink">
          {error}
        </p>
      ) : (
        <p className="pt-2 text-xs text-ink-3">{pending ? tt("creating") : tt("makes")}</p>
      )}
    </Section>
  );
}

/* Page components ------------------------------------------------------------------------------------------ */

// The editor's views, loaded only once a component is on the home (they come with BlockNote's block spec).
const ComponentBody = dynamic(() => import("@/components/editor/components/ComponentBlock").then((m) => m.ComponentBody), {
  ssr: false,
  loading: () => <SkeletonText lines={2} className="py-2 text-sm" />,
});

/** `fallback`: for a kind the catalogue doesn't name. The catalogue's own names are shared with the editor and stay as they are. */
export function componentTitle(w: Extract<Widget, { type: "component" }>, tc: ReturnType<typeof useTranslations>, fallback: string) {
  const item = CATALOGUE.find((i) => i.kind === w.settings.kind);
  return parseConfig(w.settings.config).title || (item ? tc(`${item.key}.name`) : fallback);
}

export function Component({ w }: Omit<Props<"component">, "set" | "data">) {
  const th = useTranslations("workspace.home");
  const tc = useTranslations("labels.component");
  return (
    <Section title={componentTitle(w, tc, th("component"))}>
      <div className="pt-2">
        <ComponentBody kind={w.settings.kind} c={parseConfig(w.settings.config)} />
      </div>
    </Section>
  );
}


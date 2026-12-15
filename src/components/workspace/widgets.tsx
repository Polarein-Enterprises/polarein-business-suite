"use client";

/*
 * The Workspace home's widgets (src/lib/home-layout.ts): each one's body and its settings form. Home.tsx frames them
 * (drag handle, width, show/hide, settings) and saves the layout. Page components reuse the editor's own views and
 * settings (src/components/editor/components), loaded only when one is on the home.
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useId, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { createPageFromTemplate } from "@/server/page-tools";
import type { HomeExtras, WorkspaceHome } from "@/server/workspace";
import { Row, Segmented, Select, Settings as ComponentSettings } from "@/components/editor/components/Settings";
import { MemberList } from "@/components/people/MemberList";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { NewTeamspace } from "@/components/shell/Shell";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { SkeletonText } from "@/components/ui/Skeleton";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { IconPage, IconPlus, IconTable, IconTemplate, IconWorkspace } from "@/components/ui/icons";
import { NewPage } from "./NewPage";
import { PageLink } from "./PageLink";
import { CATALOGUE, parseConfig, stringifyConfig } from "@/lib/components";
import { MEMBER_SORTS, RECENT_KINDS, TS_META, TS_SORTS, TS_STATUSES, TS_VIEWS, BUILTIN, type Widget, type WidgetSettings } from "@/lib/home-layout";
import { inboxHref, inboxSentence } from "@/lib/inbox";
import { STATUS_LABEL, timeAgo } from "@/lib/teamspace";

export type TsRow = HomeExtras["teamspaces"][number];
export type HomeData = Omit<WorkspaceHome, "teamspaces"> &
  Omit<HomeExtras, "teamspaces" | "shared"> & {
    meId: string;
    /** Mine, in sidebar order: the Members list's "Add to teamspace" menu and the filters. */
    myTeamspaces: WorkspaceHome["teamspaces"];
    /** Mine first (sidebar order), then open ones I'm not in and my archived ones. */
    teamspaces: TsRow[];
    /** null: not loaded (no visible Shared widget when the page loaded). */
    shared: HomeExtras["shared"] | null;
  };
type Props<T extends Widget["type"]> = { w: Extract<Widget, { type: T }>; data: HomeData; set: (patch: Partial<WidgetSettings<T>>) => void };

/** Edit mode: the drag handle beside a widget's title and its controls in place of its own action. Set by Home.tsx. */
export const FrameCtx = createContext<{ grip: ReactNode; controls: ReactNode } | null>(null);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const ago = (d: Date | null) => (d ? timeAgo(d) : "Never");
const control = cx(fieldClass, "border-line-input h-8 px-2 text-base");
const check = "size-4";
/** A list row's hover fill, bled 8 px past the column so the glyphs stay on the column's edge. */
const ROW_HOVER = "-mx-2 rounded-sm px-2 transition-colors hover:bg-hover";
/** A quiet text link in a section header ("Open Inbox"). */
const HEADER_LINK = "-mr-2 inline-flex h-7 items-center rounded-sm px-2 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink";

/** True after hydration: what depends on the clock or the time zone renders then, so server and client agree. */
function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}

export function Section({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  const f = useContext(FrameCtx);
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 id={id} className="flex min-w-0 items-center gap-2 text-md font-semibold text-ink">
          {f?.grip}
          <span className="truncate">{title}</span>
          {count ? <span className="num text-sm font-normal text-ink-3">{count}</span> : null}
        </h2>
        {f ? f.controls : action}
      </div>
      {children}
    </section>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="border-t border-line py-3 text-sm text-ink-3">{children}</p>;

function Glyph({ emoji, fallback }: { emoji: string | null; fallback: ReactNode }) {
  return <span className="flex w-5 shrink-0 justify-center text-base leading-none">{emoji ?? fallback}</span>;
}

function Title({ children }: { children: ReactNode }) {
  return (
    <span className="truncate text-md font-medium text-ink">
      <span className="link-slide">{children}</span>
    </span>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex h-7 items-center gap-2 text-base text-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className={check} />
      {label}
    </label>
  );
}

const toggle = <T extends string>(list: T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
const tsOptions = (data: HomeData, mine?: string): [string, string][] => [["", "Everywhere"], ...(mine ? [["mine", mine] as [string, string]] : []), ...data.myTeamspaces.map((t) => [t.id, t.name] as [string, string])];

/* Greeting -------------------------------------------------------------------------------------------- */

export function Greeting({ w, data, toolbar }: Omit<Props<"greeting">, "set"> & { toolbar?: ReactNode }) {
  const f = useContext(FrameCtx);
  const { counts } = data;
  return (
    <header className="flex flex-col gap-1 border-b border-line pb-4">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h1 className="flex min-w-0 items-center gap-2 text-title font-semibold text-ink">
          {f?.grip}
          <span className="truncate">{w.settings.title || "Workspace"}</span>
        </h1>
        {f ? f.controls : toolbar}
      </div>
      {w.settings.showStats ? (
        <p className="num text-sm text-ink-3">
          <span className="text-ink-2">{data.workspaceName}</span> · {plural(counts.teamspaces, "teamspace")} · {plural(counts.pages, "page")} · {counts.people} {counts.people === 1 ? "person" : "people"}
        </p>
      ) : null}
    </header>
  );
}

function GreetingForm({ w, set }: Omit<Props<"greeting">, "data">) {
  return (
    <>
      <Row label="Title">
        <input value={w.settings.title} placeholder="Workspace" maxLength={80} onChange={(e) => set({ title: e.target.value })} className={control} />
      </Row>
      <Check label="Show workspace stats" checked={w.settings.showStats} onChange={(showStats) => set({ showStats })} />
    </>
  );
}

/* Teamspaces ------------------------------------------------------------------------------------------ */

/** Column widths once the widget is 700 px wide; the name takes the rest. */
const TS_COL: Record<string, string> = { status: "88px", progress: "120px", members: "72px", pages: "56px", lastEdited: "112px" };
const TS_HEAD: Record<string, string> = { status: "Status", progress: "Progress", members: "Members", pages: "Pages", lastEdited: "Last edited" };
const RIGHT = new Set(["members", "pages", "lastEdited"]);

function shownTeamspaces(rows: TsRow[], s: WidgetSettings<"teamspaces">) {
  const list = rows.filter((t) => (!s.mine || t.isMember) && (s.archived || !t.archived) && (!s.status.length || s.status.includes(t.status)));
  const time = (t: TsRow) => t.lastEditedAt?.getTime() ?? -Infinity;
  if (s.sort === "name") return [...list].sort((a, b) => a.name.localeCompare(b.name));
  if (s.sort === "lastEdited") return [...list].sort((a, b) => time(b) - time(a));
  if (s.sort === "progress") return [...list].sort((a, b) => (b.showProgress && b.progress !== null ? b.progress : -1) - (a.showProgress && a.progress !== null ? a.progress : -1));
  return list;
}

function tsMeta(t: TsRow, meta: string[]) {
  const progress = t.progress === null || !t.showProgress ? null : `${t.progress}%`;
  const parts: Record<string, string | null> = { status: STATUS_LABEL[t.status], progress, members: plural(t.memberCount, "member"), pages: plural(t.pageCount, "page"), lastEdited: ago(t.lastEditedAt) };
  return [...meta.map((m) => parts[m] ?? null), t.archived ? "Archived" : null, t.isMember ? null : "Not a member"].filter(Boolean).join(" · ");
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
  return (
    <Section
      title="Teamspaces"
      count={rows.length}
      action={
        <NewTeamspace
          cant={data.cantCreateTeamspace}
          trigger={
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} className="-mr-2.5" disabled={Boolean(data.cantCreateTeamspace)}>
              New teamspace
            </Button>
          }
        />
      }
    >
      {!rows.length ? (
        <Empty>{data.teamspaces.length ? "No teamspace matches this widget's filters." : "You're not in any teamspace yet."}</Empty>
      ) : s.view === "cards" ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 border-t border-line pt-3">
          {rows.map((t, i) => (
            <li key={t.id} className="enter" style={{ "--i": i } as CSSProperties}>
              <TeamspaceDropTarget teamspaceId={t.isMember ? t.id : null} pages={t.isMember} name={t.name} className="h-full rounded-md">
                <Link href={`/t/${t.id}`} className="group flex h-full flex-col gap-2 rounded-md border border-line bg-surface-raised p-4 lift">
                  <span className="flex min-w-0 items-center gap-3">
                    <TsGlyph t={t} />
                    <Title>{t.name}</Title>
                  </span>
                  {desc && t.description ? <span className="line-clamp-2 text-sm text-ink-2">{t.description}</span> : null}
                  <span className="num mt-auto text-sm text-ink-3" suppressHydrationWarning>
                    {tsMeta(t, cols)}
                  </span>
                  {showProgress(t) ? <ProgressBar percent={t.progress} label={`${t.name} progress`} thin /> : null}
                </Link>
              </TeamspaceDropTarget>
            </li>
          ))}
        </ul>
      ) : s.view === "compact" ? (
        <ul className="border-t border-line">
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
            className="hidden h-8 items-center gap-x-4 border-t border-line text-xs text-ink-3 @min-[700px]:grid @min-[700px]:grid-cols-(--ts-cols)"
          >
            <span className="pl-8">Teamspace</span>
            {cols.map((c) => (
              <span key={c} className={cx(RIGHT.has(c) && "text-right")}>
                {TS_HEAD[c]}
              </span>
            ))}
          </div>
          <ul className="border-t border-line">
            {rows.map((t, i) => (
              <li key={t.id} className="enter border-b border-line" style={{ "--i": i, "--ts-cols": ["minmax(0,1fr)", ...cols.map((c) => TS_COL[c])].join(" ") } as CSSProperties}>
                <TeamspaceDropTarget teamspaceId={t.isMember ? t.id : null} pages={t.isMember} name={t.name}>
                  <Link href={`/t/${t.id}`} className={cx(ROW_HOVER, "group flex min-h-[calc(var(--row-list)+12px)] flex-col justify-center gap-0.5 py-2 @min-[700px]:grid @min-[700px]:grid-cols-(--ts-cols) @min-[700px]:items-center @min-[700px]:gap-x-4")}>
                    <span className="flex min-w-0 items-center gap-3">
                      <TsGlyph t={t} />
                      <span className="flex min-w-0 flex-col">
                        <Title>{t.name}</Title>
                        {desc && t.description ? <span className="hidden truncate text-sm text-ink-3 @min-[700px]:block">{t.description}</span> : null}
                        {t.archived || !t.isMember ? <span className="hidden text-sm text-ink-3 @min-[700px]:block">{t.archived ? "Archived" : "Not a member"}</span> : null}
                        <span className="num text-sm text-ink-3 @min-[700px]:hidden" suppressHydrationWarning>
                          {tsMeta(t, cols)}
                        </span>
                        {showProgress(t) ? <ProgressBar percent={t.progress} label={`${t.name} progress`} thin className="mt-1 w-24 @min-[700px]:hidden" /> : null}
                      </span>
                    </span>
                    {cols.map((c) =>
                      c === "status" ? (
                        <span key={c} className="hidden text-sm text-ink-2 @min-[700px]:block">
                          {STATUS_LABEL[t.status]}
                        </span>
                      ) : c === "progress" ? (
                        <span key={c} className="hidden @min-[700px]:block">
                          {!t.showProgress ? null : t.progress === null ? (
                            <span className="text-sm text-ink-3">–</span>
                          ) : (
                            <span className="flex items-center gap-2">
                              <ProgressBar percent={t.progress} label={`${t.name} progress`} className="w-16" />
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

function TeamspacesForm({ w, set }: Omit<Props<"teamspaces">, "data">) {
  const s = w.settings;
  return (
    <>
      <Row label="View">
        <Segmented label="View" value={s.view} onChange={(view) => set({ view })} options={TS_VIEWS.map(([v, l]) => [v, l])} />
      </Row>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-xs font-medium text-ink-3">Show</legend>
        {TS_META.map(([v, l]) => (
          <Check key={v} label={l} checked={s.meta.includes(v)} onChange={(on) => set({ meta: TS_META.map(([m]) => m).filter((m) => (m === v ? on : s.meta.includes(m))) })} />
        ))}
      </fieldset>
      <Row label="Sort">
        <Select label="Sort" value={s.sort} onChange={(v) => set({ sort: v as typeof s.sort })} options={TS_SORTS.map(([v, l]) => [v, l])} />
      </Row>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-xs font-medium text-ink-3">Status (none ticked: all)</legend>
        {TS_STATUSES.map((v) => (
          <Check key={v} label={STATUS_LABEL[v]} checked={s.status.includes(v)} onChange={(on) => set({ status: toggle(s.status, v, on) })} />
        ))}
      </fieldset>
      <Check label="Only teamspaces I'm in" checked={s.mine} onChange={(mine) => set({ mine })} />
      <Check label="Show archived" checked={s.archived} onChange={(archived) => set({ archived })} />
    </>
  );
}

/* Recently edited --------------------------------------------------------------------------------------- */

type RecentRow = HomeData["recent"][number];

function dayOf(d: Date, today: Date) {
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function RecentRows({ rows }: { rows: RecentRow[] }) {
  return (
    <ul className="border-t border-line">
      {rows.map((p, i) => {
        const glyph = <Glyph emoji={p.iconEmoji} fallback={p.kind === "database" ? <IconTable size={16} className="text-ink-3" /> : <IconPage size={16} className="text-ink-3" />} />;
        return (
          <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
            <PageLink id={p.id} title={p.title} glyph={glyph} className="group -mx-2 flex min-h-(--row-list) flex-col rounded-sm px-2 transition-colors hover:bg-hover justify-center gap-0.5 py-2 @min-[700px]:grid @min-[700px]:grid-cols-[minmax(0,1fr)_minmax(0,240px)_112px] @min-[700px]:items-center @min-[700px]:gap-x-4">
              <span className="flex min-w-0 items-center gap-3">
                {glyph}
                <span className="flex min-w-0 flex-col">
                  <Title>{p.title || "Untitled"}</Title>
                  <span className="num truncate text-sm text-ink-3 @min-[700px]:hidden" suppressHydrationWarning>
                    {p.teamspace ?? "My pages"} · {ago(p.lastEditedAt)}
                  </span>
                </span>
              </span>
              <span className="hidden truncate text-sm text-ink-2 @min-[700px]:block">{p.teamspace ?? "My pages"}</span>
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
  const rows = data.recent
    .filter((p) => (s.kind === "all" || (s.kind === "tables") === (p.kind === "database")) && (!s.teamspace || (s.teamspace === "mine" ? !p.teamspaceId : p.teamspaceId === s.teamspace)))
    .slice(0, s.count);
  const groups: [string, RecentRow[]][] = [];
  if (s.groupByDay && mounted) {
    const today = new Date();
    for (const p of rows) {
      const day = dayOf(p.lastEditedAt!, today);
      if (groups.at(-1)?.[0] === day) groups.at(-1)![1].push(p);
      else groups.push([day, [p]]);
    }
  }
  return (
    <Section title="Recently edited">
      {!rows.length ? (
        <Empty>{data.recent.length ? "Nothing matches this widget's filters." : "Nothing edited yet."}</Empty>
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

function RecentForm({ w, data, set }: Props<"recent">) {
  const s = w.settings;
  return (
    <>
      <Row label={`Show ${s.count} pages`}>
        <input type="range" min={5} max={25} value={s.count} onChange={(e) => set({ count: Number(e.target.value) })} />
      </Row>
      <Row label="Kind">
        <Segmented label="Kind" value={s.kind} onChange={(kind) => set({ kind })} options={RECENT_KINDS.map(([v, l]) => [v, l])} />
      </Row>
      <Row label="Teamspace">
        <Select label="Teamspace" value={s.teamspace ?? ""} onChange={(v) => set({ teamspace: v || null })} options={tsOptions(data, "My pages")} />
      </Row>
      <Check label="Group by day" checked={s.groupByDay} onChange={(groupByDay) => set({ groupByDay })} />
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
  return (
    <Section title="Members" count={people.length}>
      {people.length ? <MemberList people={people} teamspaces={data.myTeamspaces} meId={data.meId} compact={s.compact} /> : <Empty>No one in this teamspace yet.</Empty>}
    </Section>
  );
}

function MembersForm({ w, data, set }: Props<"members">) {
  const s = w.settings;
  return (
    <>
      <Row label="Sort">
        <Select label="Sort" value={s.sort} onChange={(v) => set({ sort: v as typeof s.sort })} options={MEMBER_SORTS.map(([v, l]) => [v, l])} />
      </Row>
      <Row label="Teamspace">
        <Select label="Teamspace" value={s.teamspace ?? ""} onChange={(v) => set({ teamspace: v || null })} options={tsOptions(data)} />
      </Row>
      <Row label="Rows">
        <Segmented label="Rows" value={s.compact ? "compact" : "detailed"} onChange={(v) => set({ compact: v === "compact" })} options={[["detailed", "Detailed"], ["compact", "Compact"]]} />
      </Row>
    </>
  );
}

/* Page lists: Favorites, My pages, Shared with me ------------------------------------------------------- */

function PageList({ rows, empty }: { rows: { id: string; title: string; iconEmoji: string | null; lastEditedAt?: Date | null }[]; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <ul className="border-t border-line">
      {rows.map((p, i) => {
        const glyph = <Glyph emoji={p.iconEmoji} fallback={<IconPage size={16} className="text-ink-3" />} />;
        return (
          <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as CSSProperties}>
            <PageLink id={p.id} title={p.title} glyph={glyph} className={cx("group grid min-h-(--row-list) grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-2", ROW_HOVER)}>
              <span className="flex min-w-0 items-center gap-3">
                {glyph}
                <Title>{p.title || "Untitled"}</Title>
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

export const Favorites = ({ data }: { data: HomeData }) => (
  <Section title="Favorites" count={data.favorites.length}>
    <PageList rows={data.favorites} empty="Star a page (☆ in its top bar) to keep it here." />
  </Section>
);

export const MyPages = ({ data }: { data: HomeData }) => (
  <Section title="My pages" count={data.myPages.length} action={<NewPage />}>
    <PageList rows={data.myPages} empty="No private pages yet." />
  </Section>
);

export const Shared = ({ data }: { data: HomeData }) => (
  <Section title="Shared with me" count={data.shared?.length}>
    {data.shared ? <PageList rows={data.shared} empty="Nothing shared with you yet." /> : <SkeletonText lines={2} className="border-t border-line py-3 text-sm" />}
  </Section>
);

/* Inbox --------------------------------------------------------------------------------------------------- */

/** The Inbox page's sentence (src/lib/inbox.ts), on one line. */
function InboxLine({ n }: { n: HomeData["inbox"]["latest"][number] }) {
  const s = inboxSentence(n);
  return (
    <>
      {s.actor ? <span className="font-medium text-ink">{s.actor} </span> : null}
      {s.verb}
      {s.page ? <span className="font-medium text-ink"> {n.pageTitle || "Untitled"}</span> : null}
    </>
  );
}

export function Inbox({ data }: { data: HomeData }) {
  const { unread, latest } = data.inbox;
  return (
    <Section
      title="Inbox"
      count={unread}
      action={
        <Link href="/inbox" className={HEADER_LINK}>
          Open Inbox
        </Link>
      }
    >
      {!latest.length ? (
        <Empty>Nothing in your Inbox.</Empty>
      ) : (
        <>
          <p className="num pb-2 text-sm text-ink-3">{unread ? `${unread} unread` : "All read"}</p>
          <ul className="border-t border-line">
            {latest.map((n) => (
              <li key={n.id} className="border-b border-line">
                <Link href={inboxHref(n)} className={cx("group flex min-h-(--row-list) items-center gap-3 py-2", ROW_HOVER)}>
                  <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-accent")} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm text-ink-2">
                      <InboxLine n={n} />
                    </span>
                    <span className="num text-xs text-ink-3" suppressHydrationWarning>
                      {timeAgo(n.createdAt)}
                      {n.readAt ? "" : " · Unread"}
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
  return (
    <Section
      title="Templates"
      action={
        <Link href="/templates" className={HEADER_LINK}>
          All templates
        </Link>
      }
    >
      <ul className="border-t border-line" aria-busy={pending}>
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
              <span className="ml-auto text-sm text-ink-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">New page</span>
            </button>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="pt-2 text-sm text-danger-ink">
          {error}
        </p>
      ) : (
        <p className="pt-2 text-xs text-ink-3">{pending ? "Creating…" : "Makes a page in My pages."}</p>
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

export const componentTitle = (w: Extract<Widget, { type: "component" }>) => parseConfig(w.settings.config).title || CATALOGUE.find((i) => i.kind === w.settings.kind)?.name || "Component";

export function Component({ w }: Omit<Props<"component">, "set" | "data">) {
  return (
    <Section title={componentTitle(w)}>
      <div className="border-t border-line pt-2">
        <ComponentBody kind={w.settings.kind} c={parseConfig(w.settings.config)} />
      </div>
    </Section>
  );
}

/* Registry ------------------------------------------------------------------------------------------------- */

export function widgetTitle(w: Widget) {
  if (w.type === "component") return componentTitle(w);
  if (w.type === "greeting") return w.settings.title || "Greeting";
  return BUILTIN.find((b) => b.type === w.type)?.name ?? "Widget";
}

/** The widget's body. `toolbar` (Customize) goes in the greeting when it heads the page. */
export function WidgetBody({ w, data, toolbar }: { w: Widget; data: HomeData; toolbar?: ReactNode }) {
  switch (w.type) {
    case "greeting":
      return <Greeting w={w} data={data} toolbar={toolbar} />;
    case "teamspaces":
      return <Teamspaces w={w} data={data} />;
    case "recent":
      return <Recent w={w} data={data} />;
    case "members":
      return <Members w={w} data={data} />;
    case "favorites":
      return <Favorites data={data} />;
    case "mypages":
      return <MyPages data={data} />;
    case "inbox":
      return <Inbox data={data} />;
    case "shared":
      return <Shared data={data} />;
    case "templates":
      return <Templates data={data} />;
    case "component":
      return <Component w={w} />;
  }
}

/**
 * The settings control for edit mode: a form (Home.tsx puts it in a popover), the component's own gear and popover,
 * or null when the widget has nothing to set.
 */
export function widgetSettings(w: Widget, data: HomeData, set: (patch: Record<string, unknown>) => void): { form: ReactNode } | { own: ReactNode } | null {
  switch (w.type) {
    case "greeting":
      return { form: <GreetingForm w={w} set={set} /> };
    case "teamspaces":
      return { form: <TeamspacesForm w={w} set={set} /> };
    case "recent":
      return { form: <RecentForm w={w} data={data} set={set} /> };
    case "members":
      return { form: <MembersForm w={w} data={data} set={set} /> };
    case "component":
      return { own: <ComponentSettings kind={w.settings.kind} config={parseConfig(w.settings.config)} onChange={(c) => set({ config: stringifyConfig(c) })} /> };
    default:
      return null;
  }
}


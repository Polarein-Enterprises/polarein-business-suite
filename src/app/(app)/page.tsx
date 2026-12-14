import Link from "next/link";
import { useId, type ReactNode } from "react";
import { MemberList } from "@/components/people/MemberList";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { NewTeamspace } from "@/components/shell/Shell";
import { Button } from "@/components/ui/Button";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconPage, IconPlus, IconWorkspace } from "@/components/ui/icons";
import { NewPage } from "@/components/workspace/NewPage";
import { PageLink } from "@/components/workspace/PageLink";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { STATUS_LABEL, timeAgo } from "@/lib/teamspace";
import { getCurrentUser } from "@/server/session";
import { getWorkspaceHome, type WorkspaceHome } from "@/server/workspace";

export const metadata = { title: "Workspace" };

/*
 * Columns once the column is 700 px wide (container query, so the side Members column can't squeeze it): name | status | progress | members | pages | last edited.
 * Page rows reuse the last two widths (336 + 3 gaps = 384, then 112) so their meta lines up with the table above.
 */
const TS_GRID = "@min-[700px]:grid-cols-[minmax(0,1fr)_88px_120px_72px_56px_112px]";
const RECENT_GRID = "@min-[700px]:grid-cols-[minmax(0,1fr)_384px_112px]";
const ROW = "group flex flex-col justify-center gap-0.5 py-2 @min-[700px]:grid @min-[700px]:items-center @min-[700px]:gap-x-4";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const ago = (d: Date | null) => (d ? timeAgo(d) : "Never");

export default async function WorkspacePage() {
  const home = await getWorkspaceHome(await getCurrentUser());
  const { counts } = home;
  return (
    <div className="flex max-w-[1040px] flex-col gap-10 min-[1440px]:max-w-none">
      <header className="flex flex-col gap-1 border-b border-line pb-4">
        <h1 className="text-title font-semibold text-ink">Workspace</h1>
        <p className="num text-sm text-ink-3">
          <span className="text-ink-2">{home.workspaceName}</span> · {plural(counts.teamspaces, "teamspace")} · {plural(counts.pages, "page")} ·{" "}
          {counts.people} {counts.people === 1 ? "person" : "people"}
        </p>
      </header>

      {/* Members sits beside the teamspaces (a side column from 1024 px, right under them from 768 px) so people are easy to drag onto one. */}
      <div className="grid gap-10 min-[1024px]:grid-cols-[minmax(0,1fr)_240px] min-[1024px]:grid-rows-[auto_1fr] min-[1440px]:grid-cols-[minmax(0,1fr)_260px] min-[1440px]:gap-x-12">
        <div className="@container min-w-0">
          <Teamspaces rows={home.teamspaces} />
        </div>
        <div className="order-last min-w-0 min-[768px]:order-none min-[1024px]:row-span-2">
          <Section title="Members" count={home.people.length}>
            <MemberList people={home.people} teamspaces={home.teamspaces} />
          </Section>
        </div>
        <div className="@container flex min-w-0 flex-col gap-10">
          <Recent rows={home.recent} />
          <div className="grid gap-10 min-[1024px]:grid-flow-col min-[1024px]:auto-cols-fr min-[1024px]:gap-12">
            <Section title="My pages" count={home.myPages.length} action={<NewPage />}>
              <PageList rows={home.myPages} empty="No private pages yet." />
            </Section>
            {home.favorites.length ? (
              <Section title="Favorites" count={home.favorites.length}>
                <PageList rows={home.favorites} empty="" />
              </Section>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col">
      <div className="flex h-9 items-center justify-between gap-3">
        <h2 id={id} className="flex items-baseline gap-2 text-md font-semibold text-ink">
          {title}
          {count ? <span className="num text-sm font-normal text-ink-3">{count}</span> : null}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="border-t border-line py-3 text-sm text-ink-3">{children}</p>;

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

function Teamspaces({ rows }: { rows: WorkspaceHome["teamspaces"] }) {
  return (
    <Section
      title="Teamspaces"
      count={rows.length}
      action={
        <NewTeamspace
          trigger={
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} className="-mr-2.5">
              New teamspace
            </Button>
          }
        />
      }
    >
      {rows.length ? (
        <>
          <div aria-hidden className={`hidden h-8 items-center gap-x-4 border-t border-line text-xs text-ink-3 @min-[700px]:grid ${TS_GRID}`}>
            <span className="pl-8">Teamspace</span>
            <span>Status</span>
            <span>Progress</span>
            <span className="text-right">Members</span>
            <span className="text-right">Pages</span>
            <span className="text-right">Last edited</span>
          </div>
          <ul className="border-t border-line">
            {rows.map((t, i) => {
              const meta = [STATUS_LABEL[t.status], t.progress === null || !t.showProgress ? null : `${t.progress}%`, plural(t.memberCount, "member"), plural(t.pageCount, "page"), ago(t.lastEditedAt)];
              return (
                <li key={t.id} className="enter border-b border-line" style={{ "--i": i } as React.CSSProperties}>
                  <TeamspaceDropTarget teamspaceId={t.id} name={t.name}>
                    <Link href={`/t/${t.id}`} className={`${ROW} min-h-14 ${TS_GRID}`}>
                      <span className="flex min-w-0 items-center gap-3">
                        <span className="flex w-5 shrink-0 justify-center">
                          <TeamspaceIcon emoji={t.iconEmoji} url={t.iconUrl} size={18} fallback={<IconWorkspace size={16} className="text-ink-3" />} />
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <Title>{t.name}</Title>
                          {t.description ? <span className="hidden truncate text-sm text-ink-3 @min-[700px]:block">{t.description}</span> : null}
                          <span className="num text-sm text-ink-3 @min-[700px]:hidden">{meta.filter(Boolean).join(" · ")}</span>
                          {t.progress === null || !t.showProgress ? null : <ProgressBar percent={t.progress} label={`${t.name} progress`} thin className="mt-1 w-24 @min-[700px]:hidden" />}
                        </span>
                      </span>
                      <span className="hidden text-sm text-ink-2 @min-[700px]:block">{STATUS_LABEL[t.status]}</span>
                      <span className="hidden @min-[700px]:block">
                        {!t.showProgress ? null : t.progress === null ? (
                          <span className="text-sm text-ink-3">–</span>
                        ) : (
                          <span className="flex items-center gap-2">
                            <ProgressBar percent={t.progress} label={`${t.name} progress`} className="w-16" />
                            <span className="num text-sm text-ink-2">{t.progress}%</span>
                          </span>
                        )}
                      </span>
                      <span className="num hidden text-right text-sm text-ink-2 @min-[700px]:block">{t.memberCount}</span>
                      <span className="num hidden text-right text-sm text-ink-2 @min-[700px]:block">{t.pageCount}</span>
                      <span className="num hidden truncate text-right text-sm text-ink-3 @min-[700px]:block">{ago(t.lastEditedAt)}</span>
                    </Link>
                  </TeamspaceDropTarget>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <Empty>You&apos;re not in any teamspace yet.</Empty>
      )}
    </Section>
  );
}

function Recent({ rows }: { rows: WorkspaceHome["recent"] }) {
  return (
    <Section title="Recently edited">
      {rows.length ? (
        <ul className="border-t border-line">
          {rows.map((p, i) => (
            <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as React.CSSProperties}>
              <PageLink id={p.id} title={p.title} glyph={<Glyph emoji={p.iconEmoji} fallback={<IconPage size={16} className="text-ink-3" />} />} className={`${ROW} min-h-11 ${RECENT_GRID}`}>
                <span className="flex min-w-0 items-center gap-3">
                  <Glyph emoji={p.iconEmoji} fallback={<IconPage size={16} className="text-ink-3" />} />
                  <span className="flex min-w-0 flex-col">
                    <Title>{p.title || "Untitled"}</Title>
                    <span className="num truncate text-sm text-ink-3 @min-[700px]:hidden">
                      {p.teamspace ?? "My pages"} · {ago(p.lastEditedAt)}
                    </span>
                  </span>
                </span>
                <span className="hidden truncate text-sm text-ink-2 @min-[700px]:block">{p.teamspace ?? "My pages"}</span>
                <span className="num hidden truncate text-right text-sm text-ink-3 @min-[700px]:block">{ago(p.lastEditedAt)}</span>
              </PageLink>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Nothing edited yet.</Empty>
      )}
    </Section>
  );
}

function PageList({ rows, empty }: { rows: WorkspaceHome["myPages"]; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <ul className="border-t border-line">
      {rows.map((p, i) => (
        <li key={p.id} className="enter border-b border-line" style={{ "--i": i } as React.CSSProperties}>
          <PageLink id={p.id} title={p.title} glyph={<Glyph emoji={p.iconEmoji} fallback={<IconPage size={16} className="text-ink-3" />} />} className="group grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-2">
            <span className="flex min-w-0 items-center gap-3">
              <Glyph emoji={p.iconEmoji} fallback={<IconPage size={16} className="text-ink-3" />} />
              <Title>{p.title || "Untitled"}</Title>
            </span>
            <span className="num text-right text-sm text-ink-3">{ago(p.lastEditedAt)}</span>
          </PageLink>
        </li>
      ))}
    </ul>
  );
}

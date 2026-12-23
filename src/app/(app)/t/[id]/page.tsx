import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { formatDate, formatDateTime } from "@/lib/format";
import { getUserLocale } from "@/i18n/request";
import { ProgressBar, ReckonModules, ReckonSummary } from "@/components/teamspace/ReckonProgress";
import { EditDetails, Resources, Section, TeamMembers, TeamspacePages } from "@/components/teamspace/TeamspaceView";
import { TeamspaceIconEditor } from "@/components/teamspace/TeamspaceIconEditor";
import { TeamspaceCover } from "@/components/page-tools/Cover";
import { IconPage } from "@/components/ui/icons";
import { canEdit } from "@/lib/teamspace-roles";
import { AppError, getTeamspaceOverview } from "@/server/pages";
import { getReckonSync } from "@/server/reckon";
import { progressFor } from "@/server/teamspace-progress";
import { TableSummary } from "@/components/teamspace/TableProgress";
import { getCurrentUser } from "@/server/session";
import { TeamspaceMeetings } from "@/components/meetings/list/TeamspaceMeetings";
import { workspaceMeta } from "@/server/meetings/core";
import { listMeetings } from "@/server/meetings/service";
import { taskTableOf } from "@/server/meetings/tasks";

const load = async (id: string) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return getTeamspaceOverview(await getCurrentUser(), id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
};
export default async function TeamspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await load(id);
  if (!data) notFound();
  const me = await getCurrentUser();
  const { teamspace: ts, members, pages, stats, recent, resources, candidates, teams, canManage, canManageSettings, canManagePeople } = data;
  const t = await getTranslations("workspace.teamspace.page");
  const tw = await getTranslations("workspace.teamspace");
  const loc = await getUserLocale();
  const { timeZone: serverZone } = new Intl.DateTimeFormat().resolvedOptions();
  const when = (d: Date) => formatDateTime(d, loc, { locale: "en-IN", timeZone: serverZone });
  const day = (d: string | null) => (d ? formatDate(d, loc, { locale: "en-IN", timeZone: "UTC" }) : t("notSet"));
  // As src/lib/teamspace.ts formatDateRange, in the person's date format.
  const dates = ts.startDate || ts.targetDate ? `${day(ts.startDate)} → ${day(ts.targetDate)}` : null;
  const status = tw(`statuses.${ts.status}`);
  const editable = canEdit(members.find((m) => m.userId === me.id)?.role);
  // Progress source: a table in this teamspace, else Reckon, else the hand-entered % (src/server/teamspace-progress.ts).
  const table = ts.progressTable ? await progressFor(me, ts.progressTable) : null;
  const reckon = !table && ts.reckonProject ? await getReckonSync(ts.reckonProject) : null;
  const modules = table?.ok ? table.progress.modules : reckon?.ok ? reckon.progress.milestones : null;
  const [meetings, { timeZone }, taskTable] = await Promise.all([listMeetings(me, { teamspaceId: ts.id, limit: 10 }), workspaceMeta(me.workspaceId), taskTableOf(ts.id, me)]);
  const details: [string, string | null][] = [
    [t("project"), ts.project],
    [t("client"), ts.client],
    [t("scope"), ts.scope],
    [t("dates"), dates],
  ];

  return (
    <div className="flex max-w-[1080px] flex-col gap-6">
      <nav aria-label={t("breadcrumb")} className="flex min-w-0 items-center gap-0.5 text-sm text-ink-3">
        <Link href="/" className="inline-flex h-5 shrink-0 items-center rounded-xs px-1.5 -ml-1.5 transition-colors hover:bg-hover hover:text-ink">
          {t("workspace")}
        </Link>
        <span aria-hidden className="text-ink-4">/</span>
        <span aria-current="page" className="truncate px-1.5 text-ink">
          {ts.name}
        </span>
      </nav>
      <TeamspaceCover teamspaceId={ts.id} url={ts.coverUrl} position={ts.coverPosition} titlePos={ts.coverTitlePos} canEdit={editable} actions={editable ? <><EditDetails ts={ts} canManage={canManage} canSettings={canManageSettings} taskTable={taskTable && { id: taskTable.tableId, source: taskTable.source }} tables={pages.filter((p) => p.kind === "database").map((p) => ({ id: p.id, title: p.title }))} /></> : null}>
        <div className="flex w-fit max-w-full min-w-0 items-center gap-3">
          {/* The logo doubles as a drag handle for putting the header on the cover. */}
          <div data-hero-drag className="shrink-0">
            <TeamspaceIconEditor teamspaceId={ts.id} emoji={ts.iconEmoji} url={ts.iconUrl} editable={canManageSettings} />
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="truncate text-title font-semibold">{ts.name}</h1>
            <p className="text-sm text-ink-3">
              {tw(`visibility.${ts.visibility}`)} · {status}
            </p>
          </div>
        </div>
      </TeamspaceCover>

      <div className="grid gap-8 min-[1180px]:grid-cols-[minmax(0,1fr)_300px] min-[1180px]:gap-12">
        <div className="flex min-w-0 flex-col gap-8">
          <Section title={t("overview")}>
            {ts.description ? <p className="text-base whitespace-pre-line text-ink-2">{ts.description}</p> : <p className="text-base text-ink-3">{t("noDescription")}</p>}
            <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 gap-y-2 text-base">
              {details.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-ink-3">{label}</dt>
                  <dd className={value ? "whitespace-pre-line text-ink" : "text-ink-3"}>{value ?? t("notSet")}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section title={table || reckon || ts.showProgress ? t("workProgress") : t("activity")}>
            {/* From a table or Reckon: live task progress. Otherwise the hand-entered %. */}
            {table ? (
              <TableSummary sync={table} statusLabel={status} showProgress={ts.showProgress} />
            ) : reckon ? (
              <ReckonSummary sync={reckon} statusLabel={status} showProgress={ts.showProgress} />
            ) : !ts.showProgress ? null : (
              <div className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between gap-3 text-base">
                  <span className={ts.progress === null ? "text-ink-3" : "num font-semibold text-ink"}>{ts.progress === null ? t("progressNotSet") : t("percent", { percent: ts.progress })}</span>
                  <span className="text-ink-2">{status}</span>
                </div>
                <ProgressBar percent={ts.progress} label={t("workProgress")} />
              </div>
            )}
            <dl className="grid grid-cols-3 gap-4 pt-2">
              <div className="flex flex-col gap-0.5">
                <dt className="text-sm text-ink-3">{t("pages")}</dt>
                <dd className="num text-base text-ink">{stats.total}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-sm text-ink-3">{t("edited7")}</dt>
                <dd className="num text-base text-ink">{stats.editedThisWeek}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-sm text-ink-3">{t("lastEdited")}</dt>
                <dd className="num text-base text-ink">{stats.lastEditedAt ? when(stats.lastEditedAt) : t("never")}</dd>
              </div>
            </dl>
            {recent.length ? (
              <div className="flex flex-col pt-2">
                <h3 className="pb-1 text-xs font-medium text-ink-3">{t("recent")}</h3>
                {recent.map((p) => (
                  <Link key={p.id} href={`/p/${p.id}`} className="-mx-2 flex h-8 items-center gap-2 rounded-sm px-2 text-base text-ink-2 transition-colors hover:bg-hover hover:text-ink pointer-coarse:h-11">
                    <span className="w-4 shrink-0 text-center text-sm">{p.iconEmoji ?? <IconPage size={15} className="inline text-ink-3" />}</span>
                    <span className="min-w-0 flex-1 truncate">{p.title || t("untitled")}</span>
                    <span className="num shrink-0 text-sm text-ink-3">{when(p.lastEditedAt!)}</span>
                  </Link>
                ))}
              </div>
            ) : null}
          </Section>

          {modules?.length ? (
            <Section title={t("modules")}>
              <ReckonModules milestones={modules} showProgress={ts.showProgress} />
            </Section>
          ) : null}

          <Section title={t("meetings")}>
            <TeamspaceMeetings teamspaceId={ts.id} initial={meetings} timeZone={timeZone} canAdd={editable && me.role !== "guest"} />
          </Section>

          {/* The sidebar shows this same tree (and its "+") from 1180 px; only the rail and phones need it here. */}
          <div className="sb-full:hidden">
            <Section title={t("pages")}>
              <div className="-mx-2.5">
                <TeamspacePages ts={ts} rows={pages} />
              </div>
            </Section>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-8">
          <TeamMembers teamspaceId={ts.id} teamspaceName={ts.name} meId={me.id} members={members} candidates={candidates} teams={teams} canManage={canManagePeople} />
          <Resources teamspaceId={ts.id} resources={resources} />
        </div>
      </div>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const data = await load((await params).id).catch(() => null);
  const t = await getTranslations("workspace.teamspace.page");
  return { title: data ? data.teamspace.name : t("notFound") };
}

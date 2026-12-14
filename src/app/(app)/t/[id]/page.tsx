import Link from "next/link";
import { notFound } from "next/navigation";
import { ProgressBar, ReckonModules, ReckonSummary } from "@/components/teamspace/ReckonProgress";
import { EditDetails, Resources, Section, TeamMembers, TeamspacePages } from "@/components/teamspace/TeamspaceView";
import { TeamspaceIconEditor } from "@/components/teamspace/TeamspaceIconEditor";
import { TeamspaceCover } from "@/components/page-tools/Cover";
import { IconPage } from "@/components/ui/icons";
import { STATUS_LABEL, VISIBILITY_LABEL, formatDateRange } from "@/lib/teamspace";
import { AppError, getTeamspaceOverview } from "@/server/pages";
import { getReckonSync } from "@/server/reckon";
import { getCurrentUser } from "@/server/session";

const load = async (id: string) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return getTeamspaceOverview(await getCurrentUser(), id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
};
const when = (d: Date) => d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

export default async function TeamspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await load(id);
  if (!data) notFound();
  const me = await getCurrentUser();
  const { teamspace: ts, members, pages, stats, recent, resources, candidates } = data;
  const dates = formatDateRange(ts.startDate, ts.targetDate);
  const reckon = ts.reckonProject ? await getReckonSync(ts.reckonProject) : null;
  const details: [string, string | null][] = [
    ["Project", ts.project],
    ["Client", ts.client],
    ["Scope", ts.scope],
    ["Dates", dates],
  ];

  return (
    <div className="flex max-w-[1080px] flex-col gap-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm text-ink-2">
        <Link href="/" className="hover:text-ink">
          Workspace
        </Link>
        <span className="text-ink-3">/</span>
        <span aria-current="page" className="truncate text-ink">
          {ts.name}
        </span>
      </nav>
      <TeamspaceCover teamspaceId={ts.id} url={ts.coverUrl} position={ts.coverPosition}>
      <header className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <TeamspaceIconEditor teamspaceId={ts.id} emoji={ts.iconEmoji} url={ts.iconUrl} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="truncate text-title font-semibold">{ts.name}</h1>
            <p className="text-sm text-ink-3">
              {VISIBILITY_LABEL[ts.visibility]} · {STATUS_LABEL[ts.status]}
            </p>
          </div>
        </div>
        <EditDetails ts={ts} />
      </header>
      </TeamspaceCover>

      <div className="grid gap-8 min-[1180px]:grid-cols-[minmax(0,1fr)_300px] min-[1180px]:gap-12">
        <div className="flex min-w-0 flex-col gap-8">
          <Section title="Overview">
            {ts.description ? <p className="text-base whitespace-pre-line text-ink-2">{ts.description}</p> : <p className="text-base text-ink-3">No description yet.</p>}
            <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 gap-y-2 text-base">
              {details.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-ink-3">{label}</dt>
                  <dd className={value ? "whitespace-pre-line text-ink" : "text-ink-3"}>{value ?? "Not set"}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section title={reckon || ts.showProgress ? "Work progress" : "Activity"}>
            {/* Linked to Reckon: live task progress. Otherwise the hand-entered %. */}
            {reckon ? (
              <ReckonSummary sync={reckon} statusLabel={STATUS_LABEL[ts.status]} showProgress={ts.showProgress} />
            ) : !ts.showProgress ? null : (
              <div className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between gap-3 text-base">
                  <span className={ts.progress === null ? "text-ink-3" : "num font-semibold text-ink"}>{ts.progress === null ? "Progress not set" : `${ts.progress}% done`}</span>
                  <span className="text-ink-2">{STATUS_LABEL[ts.status]}</span>
                </div>
                <ProgressBar percent={ts.progress} label="Work progress" />
              </div>
            )}
            <dl className="grid grid-cols-3 gap-4 pt-2">
              <div className="flex flex-col gap-0.5">
                <dt className="text-sm text-ink-3">Pages</dt>
                <dd className="num text-base text-ink">{stats.total}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-sm text-ink-3">Edited in 7 days</dt>
                <dd className="num text-base text-ink">{stats.editedThisWeek}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-sm text-ink-3">Last edited</dt>
                <dd className="num text-base text-ink">{stats.lastEditedAt ? when(stats.lastEditedAt) : "Never"}</dd>
              </div>
            </dl>
            {recent.length ? (
              <div className="flex flex-col pt-2">
                <h3 className="pb-1 text-sm text-ink-3">Recently edited</h3>
                {recent.map((p) => (
                  <Link key={p.id} href={`/p/${p.id}`} className="flex h-8 items-center gap-2 text-base text-ink-2 hover:text-ink">
                    <span className="w-4 shrink-0 text-center text-sm">{p.iconEmoji ?? <IconPage size={15} className="inline text-ink-3" />}</span>
                    <span className="min-w-0 flex-1 truncate">{p.title || "Untitled"}</span>
                    <span className="num shrink-0 text-sm text-ink-3">{when(p.lastEditedAt!)}</span>
                  </Link>
                ))}
              </div>
            ) : null}
          </Section>

          {reckon?.ok ? (
            <Section title="Modules">
              <ReckonModules milestones={reckon.progress.milestones} showProgress={ts.showProgress} />
            </Section>
          ) : null}

          <Section title="Pages">
            <div className="-mx-2.5">
              <TeamspacePages ts={ts} rows={pages} />
            </div>
          </Section>
        </div>

        <div className="flex min-w-0 flex-col gap-8">
          <TeamMembers teamspaceId={ts.id} teamspaceName={ts.name} meId={me.id} members={members} candidates={candidates} />
          <Resources teamspaceId={ts.id} resources={resources} />
        </div>
      </div>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const data = await load((await params).id).catch(() => null);
  return { title: data ? data.teamspace.name : "Not found" };
}

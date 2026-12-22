import { newFromMeetingsToday, rowOrigin, rowOrigins } from "@/server/meetings/tasks";
import Link from "next/link";
import { tableUpdating } from "@/server/table-work";
import { and, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { db, schema } from "@/server/db";
import { getTranslations } from "next-intl/server";
import { after } from "next/server";
import { maybeSweepOrphans } from "@/server/orphans";
import { PageView } from "@/components/page/PageView";
import { DashboardPageView, DatabaseView } from "@/components/page/LazyViews";
import { RowProps } from "@/components/database/RowProps";
import { RepeatMenu } from "@/components/database/RepeatMenu";
import { maskDeniedWidgets, parseDashboardWidgets, widgetSource, type DashboardWidget } from "@/lib/dashboards";
import { getVisibleProps, getRowContext, rowCommentCounts, workspacePeople } from "@/server/databases";
import { listViews, runView } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { AppError, getPage, pageAccess } from "@/server/pages";
import { recordViewFor } from "@/server/analytics";
import { atLeast } from "@/lib/access";
import { getPageExtras } from "@/server/page-data";
import { MeetingList } from "@/components/meetings/list/MeetingList";
import { listPageMeetings } from "@/server/meeting-actions";
import { workspaceMeta } from "@/server/meetings/core";
import { listMeetings } from "@/server/meetings/service";
import { exportAllowed } from "@/server/org-security";

import { getCurrentUser, getWorkspace, type CurrentUser } from "@/server/session";
import { accessGate } from "@/server/access-gate";
import { isClient } from "@/lib/access";
import { listClientNav } from "@/server/client-shell";
import { NoAccess } from "@/components/share/RequestAccess";

/** A dashboard's widgets for this viewer (M1: widgets on tables they can't open are masked). */
async function dashboardWidgetsFor(user: CurrentUser, props: Record<string, unknown> | null): Promise<DashboardWidget[]> {
  const widgets = parseDashboardWidgets(props);
  const ids = [...new Set(widgets.map(widgetSource).filter((x): x is string => Boolean(x)))];
  const open = new Map(await Promise.all(ids.map(async (id) => [id, Boolean((await pageAccess(user, id))?.level)] as const)));
  return maskDeniedWidgets(widgets, (id) => open.get(id) === true);
}

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const t = await getTranslations("page.route");
  // 7.3: a meeting is a page of kind "meeting"; it opens in Meetings, which checks access (attendees too).
  const [kind] = await db.select({ kind: schema.pages.kind }).from(schema.pages).where(and(eq(schema.pages.id, id), eq(schema.pages.workspaceId, user.workspaceId)));
  if (kind?.kind === "meeting") redirect(`/meetings/${id}`);
  after(() => maybeSweepOrphans(user.workspaceId)); // M2/M3: hourly, after the response
  const data = await getPage(user, id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!data) {
    // 7.1: a page that exists in this workspace but isn't open to me offers "Request access" instead of a 404.
    const gate = await accessGate(user, id);
    return gate ? <NoAccess pageId={id} ownerName={gate.ownerName} requested={gate.requested} /> : notFound();
  }
  // 7.6 AC-14: a client's breadcrumb holds only ancestors shared with them and never a teamspace name; "Linked from" doesn't exist for them.
  const clientNav = isClient(user) ? await listClientNav(user) : null;
  const shared = new Set(clientNav?.pages.map((p) => p.id));
  const { page, isFavorite, level, publicLink } = data;
  const home = clientNav ? { name: (await getWorkspace(user.workspaceId))?.name ?? t("home"), iconEmoji: null, iconUrl: null } : data.home;
  const crumbs = clientNav ? data.crumbs.filter((c) => shared.has(c.id)) : data.crumbs;
  const acc = await pageAccess(user, id);
  const copyOff = !acc?.canDownload; // 7.1: the owner turned off download, print and copy for viewers and commenters
  const exportOff = !(await exportAllowed(user)); // Settings ▸ Security "Allow page export"
  // 7.6: below Can edit the views are read-only (the editor, the table's cells); requirePage refuses the
  // writes and collab makes the connection read-only.
  const homeLink = { name: home.name, iconEmoji: home.iconEmoji, iconUrl: home.iconUrl, href: page.teamspaceId && !clientNav ? `/t/${page.teamspaceId}` : "/" };
  if ((page.kind === "dashboard" || page.kind === "database") && !page.deletedAt) recordViewFor(user, page.id); // 7.4 (pages record theirs in getPageExtras)
  if (page.kind === "dashboard" && !page.deletedAt) {
    return (
      <DashboardPageView
        key={page.id}
        page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji }}
        home={homeLink}
        crumbs={crumbs}
        isFavorite={isFavorite}
        initialWidgets={await dashboardWidgetsFor(user, page.props)}
        userName={user.name}
        level={level}
        publicLink={publicLink}
      />
    );
  }
  if (page.kind === "database" && !page.deletedAt) {
    // Saved views (src/server/views.ts): ?v= picks the tab, ?q= searches, ?more=<n>:<group> is "Load more".
    const sp = await searchParams;
    const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
    const [props, people] = await Promise.all([getVisibleProps(user, page.id) as Promise<Prop[]>, workspacePeople(user)]);
    const views = await listViews(user, page.id, props);
    const active = views.find((v) => v.id === one(sp.v)) ?? views[0];
    const search = one(sp.q).slice(0, 200);
    const shown = Object.fromEntries(
      [sp.more ?? []].flat().flatMap((m) => {
        const i = m.indexOf(":");
        const n = Number(m.slice(0, i));
        return i > 0 && Number.isInteger(n) && n > 0 ? [[m.slice(i + 1), Math.min(n, 10_000)]] : [];
      }),
    );
    const day = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "");
    const dateWindow = day(one(sp.from)) && day(one(sp.to)) ? { start: one(sp.from), end: one(sp.to) } : undefined; // calendar days (M4)
    const data = await runView(user, page.id, active.spec, { search, shown, window: dateWindow }, { props, people });
    const rowIds = data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((s) => s.rows)]).map((r) => r.id);
    return (
      <DatabaseView
        key={page.id}
        page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji }}
        home={homeLink}
        crumbs={crumbs}
        isFavorite={isFavorite}
        props={props}
        people={people}
        views={views}
        activeId={active.id}
        data={data}
        updating={await tableUpdating(page.id)}
        search={search}
        note={typeof page.props?.note === "string" ? page.props.note : null}
        level={level}
        publicLink={publicLink}
        userName={user.name}
        dbLocked={Boolean(page.pageOptions?.dbLocked)}
        showDescription={page.pageOptions?.showDescription !== false}
        fullWidth={page.pageOptions?.width === "full" || (page.pageOptions as { fullWidth?: boolean } | null)?.fullWidth === true}
        commentCounts={await rowCommentCounts(rowIds)}
        exportOff={exportOff || copyOff}
        meetingOrigins={await rowOrigins(rowIds)}
        meetingStrip={await newFromMeetingsToday(user.workspaceId, page.id)}
      />
    );
  }
  const [row, extras] = page.deletedAt ? [null, null] : await Promise.all([getRowContext(user, page), getPageExtras(user, page)]);
  const dbAccess = row ? await pageAccess(user, row.database.id) : null;
  const schemaEditable = Boolean(dbAccess?.level && atLeast(dbAccess.level, "edit") && atLeast(level, "edit") && !dbAccess.page.pageOptions?.dbLocked);
  const origin = row ? await rowOrigin(page.id) : null;
  const rowMeetings = row ? { ...(await listMeetings(user, { linkedPageId: page.id, limit: 10 })), timeZone: (await workspaceMeta(user.workspaceId)).timeZone } : { items: [], nextCursor: null, timeZone: "UTC" };
  return (
    <PageView
      titleLock={row?.titleLock ?? undefined}
      key={page.id}
      page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji, inTrash: Boolean(page.deletedAt) }}
      home={homeLink}
      crumbs={crumbs}
      isFavorite={isFavorite}
      userName={user.name}
      {...extras}
      {...(clientNav ? { backlinks: [] } : {})}
      titleAdornment={row ? <RepeatMenu rowId={page.id} /> : undefined}
      properties={row ? <div className="flex flex-col gap-2">{origin ? <Link href={`/meetings/${origin.meetingId}`} className="inline-flex h-6 w-fit max-w-full items-center gap-1 truncate rounded-full bg-surface-sunken px-2.5 text-xs text-ink-2 hover:text-ink">{origin.title ? t("fromMeetingTitled", { title: origin.title }) : t("fromMeeting")}</Link> : null}<div inert={level === "view" || level === "comment" || undefined}><RowProps key={`${page.id}:props`} rowId={page.id} {...row} canEditSchema={schemaEditable} /></div>{rowMeetings.items.length ? <section aria-label={t("meetings")} className="flex flex-col gap-1"><h2 className="text-md font-semibold text-ink">{t("meetings")}</h2><div className="-mx-2"><MeetingList initial={rowMeetings} timeZone={rowMeetings.timeZone} load={(c) => listPageMeetings(page.id, c)} empty="" showContext={false} /></div></section> : null}</div> : null}
      level={level}
      publicLink={publicLink}
      exportOff={exportOff}
      copyOff={copyOff}
    />
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getPage(await getCurrentUser(), id).catch(() => null);
  const t = await getTranslations("page.route");
  return { title: data ? data.page.title || t("untitled") : t("notFound") };
}

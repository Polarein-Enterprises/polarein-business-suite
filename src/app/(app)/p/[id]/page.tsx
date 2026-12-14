import { notFound } from "next/navigation";
import { PageView } from "@/components/page/PageView";
import { DatabaseView } from "@/components/database/DatabaseView";
import { DashboardPageView } from "@/components/dashboard/DashboardPageView";
import { RowProps } from "@/components/database/RowProps";
import { parseDashboardWidgets } from "@/lib/dashboards";
import { getProps, getRowContext, rowCommentCounts, workspacePeople } from "@/server/databases";
import { listViews, runView } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { AppError, getPage } from "@/server/pages";
import { getPageExtras } from "@/server/page-data";

import { getCurrentUser } from "@/server/session";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const data = await getPage(user, id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!data) notFound();
  const { page, home, crumbs, isFavorite, level, publicLink } = data;
  // 7.6: below Can edit the views are read-only (the editor, the table's cells); requirePage refuses the
  // writes and collab makes the connection read-only.
  const homeLink = { name: home.name, iconEmoji: home.iconEmoji, iconUrl: home.iconUrl, href: page.teamspaceId ? `/t/${page.teamspaceId}` : "/" };
  if (page.kind === "dashboard" && !page.deletedAt) {
    return (
      <DashboardPageView
        key={page.id}
        page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji }}
        home={homeLink}
        crumbs={crumbs}
        isFavorite={isFavorite}
        initialWidgets={parseDashboardWidgets(page.props)}
        level={level}
        publicLink={publicLink}
      />
    );
  }
  if (page.kind === "database" && !page.deletedAt) {
    // Saved views (src/server/views.ts): ?v= picks the tab, ?q= searches, ?more=<n>:<group> is "Load more".
    const sp = await searchParams;
    const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
    const [props, people] = await Promise.all([getProps(page.id) as Promise<Prop[]>, workspacePeople(user)]);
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
    const data = await runView(user, page.id, active.spec, { search, shown }, { props, people });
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
        search={search}
        note={typeof page.props?.note === "string" ? page.props.note : null}
        level={level}
        publicLink={publicLink}
        userName={user.name}
        dbLocked={Boolean(page.pageOptions?.dbLocked)}
        commentCounts={await rowCommentCounts(rowIds)}
      />
    );
  }
  const [row, extras] = page.deletedAt ? [null, null] : await Promise.all([getRowContext(user, page), getPageExtras(user, page)]);
  return (
    <PageView
      key={page.id}
      page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji, inTrash: Boolean(page.deletedAt) }}
      home={homeLink}
      crumbs={crumbs}
      isFavorite={isFavorite}
      userName={user.name}
      {...extras}
      properties={row ? <div inert={level === "view" || level === "comment" || undefined}><RowProps key={`${page.id}:props`} rowId={page.id} {...row} /></div> : null}
      level={level}
      publicLink={publicLink}
    />
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getPage(await getCurrentUser(), id).catch(() => null);
  return { title: data ? data.page.title || "Untitled" : "Not found" };
}

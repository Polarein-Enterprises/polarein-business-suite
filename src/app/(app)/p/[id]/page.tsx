import { notFound } from "next/navigation";
import { PageView } from "@/components/page/PageView";
import { DatabaseView } from "@/components/database/DatabaseView";
import { RowProps } from "@/components/database/RowProps";
import { getDatabase, getRowContext, rowCommentCounts } from "@/server/databases";
import { AppError, getPage } from "@/server/pages";
import { getPageExtras } from "@/server/page-data";

import { getCurrentUser } from "@/server/session";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const data = await getPage(user, id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!data) notFound();
  const { page, home, crumbs, isFavorite, level, publicLink } = data;
  // 7.6: below Can edit the views are read-only (the editor, the table's cells); requirePage refuses the
  // writes and collab makes the connection read-only.
  const homeLink = { name: home.name, iconEmoji: home.iconEmoji, iconUrl: home.iconUrl, href: page.teamspaceId ? `/t/${page.teamspaceId}` : "/" };
  if (page.kind === "database" && !page.deletedAt) {
    const db = await getDatabase(user, page);
    return (
      <DatabaseView
        key={page.id}
        page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji }}
        home={homeLink}
        crumbs={crumbs}
        isFavorite={isFavorite}
        {...db}
        level={level}
        publicLink={publicLink}
        userName={user.name}
        commentCounts={await rowCommentCounts(db.rows.map((r) => r.id))}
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

import { notFound } from "next/navigation";
import { PageView } from "@/components/page/PageView";
import { DatabaseView } from "@/components/database/DatabaseView";
import { RowProps } from "@/components/database/RowProps";
import { getDatabase, getRowContext } from "@/server/databases";
import { AppError, getPage } from "@/server/pages";

import { getCurrentUser } from "@/server/session";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const data = await getPage(user, id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!data) notFound();
  const { page, home, crumbs, isFavorite } = data;
  const homeLink = { name: home.name, iconEmoji: home.iconEmoji, iconUrl: home.iconUrl, href: page.teamspaceId ? `/t/${page.teamspaceId}` : "/" };
  if (page.kind === "database" && !page.deletedAt)
    return <DatabaseView key={page.id} page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji }} home={homeLink} crumbs={crumbs} isFavorite={isFavorite} {...await getDatabase(user, page)} />;
  const row = page.deletedAt ? null : await getRowContext(user, page);
  return (
    <>
      {row ? <RowProps key={`${page.id}:props`} rowId={page.id} {...row} /> : null}
      <PageView
        key={page.id}
        page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji, inTrash: Boolean(page.deletedAt) }}
        home={homeLink}
        crumbs={crumbs}
        isFavorite={isFavorite}
        userName={user.name}
      />
    </>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getPage(await getCurrentUser(), id).catch(() => null);
  return { title: data ? data.page.title || "Untitled" : "Not found" };
}

import { notFound } from "next/navigation";
import { PageView } from "@/components/page/PageView";
import { DatabaseView } from "@/components/database/DatabaseView";
import { RowProps } from "@/components/database/RowProps";
import { getDatabase, getRowContext } from "@/server/databases";
import { AppError, getPage } from "@/server/pages";
import { getPageExtras } from "@/server/page-data";

import { getCurrentUser } from "@/server/session";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const data = await getPage(user, id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!data) notFound();
  const { page, home, crumbs, isFavorite, role } = data;
  // ponytail: Viewers get the page made inert (no typing, clicks or focus) rather than a read-only editor mode;
  // the server refuses their edits too (requirePage). Full 7.6 permissions, and a collab-server check, come later.
  const wrap = (el: React.ReactNode) => (role === "viewer" ? <ViewOnly>{el}</ViewOnly> : el);
  const homeLink = { name: home.name, iconEmoji: home.iconEmoji, iconUrl: home.iconUrl, href: page.teamspaceId ? `/t/${page.teamspaceId}` : "/" };
  if (page.kind === "database" && !page.deletedAt)
    return wrap(<DatabaseView key={page.id} page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji }} home={homeLink} crumbs={crumbs} isFavorite={isFavorite} {...await getDatabase(user, page)} />);
  const [row, extras] = page.deletedAt ? [null, null] : await Promise.all([getRowContext(user, page), getPageExtras(user, page)]);
  return wrap(
    <PageView
      key={page.id}
      page={{ id: page.id, title: page.title, iconEmoji: page.iconEmoji, inTrash: Boolean(page.deletedAt) }}
      home={homeLink}
      crumbs={crumbs}
      isFavorite={isFavorite}
      userName={user.name}
      {...extras}
      properties={row ? <RowProps key={`${page.id}:props`} rowId={page.id} {...row} /> : null}
    />,
  );
}

function ViewOnly({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="mx-auto w-full max-w-[720px] text-sm text-ink-3">View only. You're a Viewer in this teamspace.</p>
      <div inert>{children}</div>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getPage(await getCurrentUser(), id).catch(() => null);
  return { title: data ? data.page.title || "Untitled" : "Not found" };
}

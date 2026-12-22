/*
 * 7.6.8 public link page: a page shared with "Anyone with the link", outside the app shell. Read-only HTML
 * from the stored body (src/server/blocknote.ts), tables as a plain table, and comments marked "For client"
 * shown read-only (src/components/share/PublicPage.tsx). Visitors cannot comment. Hidden from search engines here and in
 * next.config.ts (X-Robots-Tag). A revoked or expired link shows only "This link no longer works".
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { areaMessages } from "@/i18n/request";
import { galleryCover } from "@/lib/page-options";
import { PublicBody } from "@/components/share/PublicPage";
import { HeroBox } from "@/components/page-tools/Cover";
import { notFound, redirect } from "next/navigation";
import { countView, ipAllowed, linkAllowed, liveLink, loadPublicPage } from "@/server/public-share";
import { getSignedInUser } from "@/server/session";
import { db, schema } from "@/server/db";
import { withWorkspace } from "@/server/db/tenant";

const ROBOTS = { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } };

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const data = await loadPublicPage((await params).token);
  const t = await getTranslations("public.page");
  return { title: data ? data.page.title || t("untitled") : t("notWorkingTitle"), robots: ROBOTS, referrer: "no-referrer" };
}

export default async function SharedPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // 7.1: an Editor link opens in the app for signed-in members of the workspace (that is where they can edit).
  // AC-12: over the request cap, or any failure, is the one not-found page (not-found.tsx), after the same single lookup.
  if (!(await ipAllowed("page"))) notFound();
  const link = await liveLink(null, /^[A-Za-z0-9_-]{16,64}$/.test(token) ? token : "");
  if (link && !(await linkAllowed(link.id, "page"))) notFound();
  // Opening a link with its token is what gives a signed-in member its level inside the app (src/server/pages.ts linkLevelFor).
  if (link) {
    const me = await getSignedInUser();
    if (me && me.workspaceId === link.workspaceId) {
      await db.insert(schema.shareLinkRedemptions).values({ linkId: link.id, userId: me.id }).onConflictDoNothing();
      if (link.level === "edit") redirect(`/p/${link.pageId}`);
    }
  }
  const data = await loadPublicPage(token);
  if (!data || !link) notFound();
  await withWorkspace(link.workspaceId, () => countView(link.id));
  const { page } = data;
  const t = await getTranslations("public.page");
  const gallery = galleryCover(page.coverUrl);
  // The icon and title, as the editor placed them: on the cover, or below it.
  const hero = page.coverUrl ? page.heroPos : null;
  const identity = (
    <>
      {page.iconEmoji ? <div className="text-page-icon">{page.iconEmoji}</div> : null}
      <h1 className="text-page-title font-bold text-ink">{page.title || t("untitled")}</h1>
    </>
  );
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <div className="flex h-10 items-center justify-between gap-4 border-b border-line px-4 text-sm text-ink-3">
        <span>{t("sharedFrom")}</span>
        <span>{t("viewOnly")}</span>
      </div>
      {page.coverUrl ? (
        <div
          className="relative h-[30vh] max-h-72 w-full overflow-hidden bg-cover"
          style={gallery ? { background: gallery.css } : { backgroundImage: `url(${page.coverUrl})`, backgroundPosition: `center ${page.coverPosition}%` }}
        >
          {hero ? (
            <HeroBox pos={hero} cover={page.coverUrl} className="w-[min(720px,calc(100%-32px))] gap-3">
              {identity}
            </HeroBox>
          ) : null}
        </div>
      ) : null}
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 pt-10 pb-24 sm:px-6">
        {hero ? null : <header className={page.coverUrl && page.iconEmoji ? "-mt-20 flex flex-col gap-3" : "flex flex-col gap-3"}>{identity}</header>}
        {data.table ? (
          <div className="overflow-x-auto">
            <table className="num w-full border-collapse text-base">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  {data.table.columns.map((c, i) => (
                    <th key={i} scope="col" className="h-8 px-2 font-medium whitespace-nowrap">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.table.rows.map((r, i) => (
                  <tr key={i} className="h-(--row-table) border-b border-(--row-line) hover:bg-hover">
                    {r.map((v, j) => (
                      <td key={j} className={j === 0 ? "px-2 font-medium" : "px-2 text-ink-2"}>
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="num pt-2 text-sm text-ink-3">{t("rows", { count: data.table.rows.length })}</p>
          </div>
        ) : null}
        <NextIntlClientProvider messages={await areaMessages("public")}>
          <PublicBody blocks={data.blocks} threads={data.threads} />
        </NextIntlClientProvider>
      </main>
    </div>
  );
}

/*
 * 7.1 /p/<id>/copy: a share link ending in /copy opens "Make a copy?" (like Google's /copy links). Needs access to the
 * page and, for Viewers and Commenters, the page's download/print/copy setting on; otherwise it says why not.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CopyScreen } from "@/components/share/MakeCopy";
import { NoAccess } from "@/components/share/RequestAccess";
import { accessGate } from "@/server/access-gate";
import { NOT_ALLOWED_DOWNLOAD, pageAccess } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

export default async function CopyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const a = await pageAccess(user, id);
  if (!a?.level) {
    const gate = await accessGate(user, id);
    return gate ? <NoAccess pageId={id} ownerName={gate.ownerName} requested={gate.requested} /> : notFound();
  }
  const t = await getTranslations("page.route");
  const title = a.page.title || t("untitled");
  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col gap-4 px-4 py-16">
      <h1 className="text-xl font-semibold text-ink">{t("copyHeading", { title })}</h1>
      {a.canDownload && !a.page.deletedAt ? (
        <CopyScreen pageId={id} />
      ) : (
        <p className="text-base text-ink-2">{a.page.deletedAt ? t("inTrash") : NOT_ALLOWED_DOWNLOAD}</p>
      )}
      <Link href={`/p/${id}`} className="text-sm text-ink-3 hover:text-ink hover:underline">
        {t("back")}
      </Link>
    </div>
  );
}

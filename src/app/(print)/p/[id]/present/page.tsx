/*
 * Present: a page full screen and read-only, no app shell, larger type. Each top-level heading starts a section;
 * the arrow keys move between them (src/components/page/Present.tsx). Body: BlockNote's HTML export per block.
 */
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Present } from "@/components/page/Present";
import { stateToBlocksHTML } from "@/server/blocknote";
import { pageSubtree } from "@/server/page-data";
import { AppError, requirePage } from "@/server/pages";
import { bodyFor } from "@/server/reader-body";
import { getCurrentUser } from "@/server/session";

export default async function PresentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const page = await requirePage(user, id, "view").catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!page || page.deletedAt) notFound();
  const [self] = await pageSubtree(page.id, false);
  // BlockNote's exporter escapes the text; this is the same HTML the print view and public links show.
  const blocks = await stateToBlocksHTML(await bodyFor(user, self?.state));
  const t = await getTranslations("page.route");
  return <Present page={{ id: page.id, title: page.title || t("untitled"), iconEmoji: page.iconEmoji }} blocks={blocks} />;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const page = await requirePage(await getCurrentUser(), id, "view").catch(() => null);
  const t = await getTranslations("page.route");
  return { title: page ? t("present", { title: page.title || t("untitled") }) : t("notFound") };
}

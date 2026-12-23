/*
 * WS-12 PDF export: a clean print view of a page (no app shell), printed with the browser's own
 * "Save as PDF". Body from the stored Yjs state via BlockNote's HTML export (src/server/blocknote.ts).
 */
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { galleryCover } from "@/lib/page-options";
import { PrintButton } from "@/components/page-tools/PrintButton";
import { stateToHTML } from "@/server/blocknote";
import { pageSubtree } from "@/server/page-data";
import { AppError, requireDownload, requirePage } from "@/server/pages";
import { bodyFor } from "@/server/reader-body";
import { getCurrentUser } from "@/server/session";
import { fontStack } from "@/lib/page-fonts";
import { readPageOptions } from "@/lib/page-options";

const CSS = `
  .pbs-print { max-width: 720px; margin: 0 auto; padding: 32px 24px 64px; color: var(--ink); font-size: 15px; line-height: 1.6; }
  .pbs-print h1.pbs-print-title { font-size: 40px; line-height: 1.2; font-weight: 700; letter-spacing: -0.026em; margin: 8px 0 24px; }
  .pbs-print .pbs-print-cover { height: 180px; border-radius: 8px; background-size: cover; background-position: center; margin-bottom: 24px; }
  .pbs-print-body h1 { font-size: 24px; font-weight: 600; margin: 28px 0 8px; }
  .pbs-print-body h2 { font-size: 20px; font-weight: 600; margin: 24px 0 6px; }
  .pbs-print-body h3 { font-size: 17px; font-weight: 600; margin: 20px 0 4px; }
  .pbs-print-body p { margin: 4px 0; min-height: 1em; }
  .pbs-print-body ul, .pbs-print-body ol { padding-left: 24px; margin: 4px 0; }
  .pbs-print-body ul { list-style: disc; } .pbs-print-body ol { list-style: decimal; }
  .pbs-print-body blockquote { border-left: 2px solid var(--line-strong); padding-left: 12px; color: var(--ink-2); margin: 8px 0; }
  .pbs-print-body pre { border: 1px solid var(--line); background: var(--surface); border-radius: 8px; padding: 12px; overflow-x: auto; font-size: 13px; white-space: pre-wrap; }
  .pbs-print-body code { font-family: ui-monospace, Menlo, monospace; font-size: 0.9em; }
  .pbs-print-body table { border-collapse: collapse; margin: 8px 0; } .pbs-print-body td, .pbs-print-body th { border: 1px solid var(--line-strong); padding: 4px 8px; text-align: left; }
  .pbs-print-body img { max-width: 100%; } .pbs-print-body a { text-decoration: underline; }
  .pbs-print-body hr { border: 0; border-top: 1px solid var(--line); margin: 16px 0; }
  .pbs-print-body figure[data-pbs-video] { margin: 8px 0; display: flex; flex-direction: column; gap: 6px; }
  .pbs-print-body figure[data-pbs-video] a { position: relative; display: block; aspect-ratio: 16 / 9; overflow: hidden; background: #000; border: 1px solid var(--line); border-radius: 6px; text-decoration: none; }
  .pbs-print-body figure[data-pbs-video] img { width: 100%; height: 100%; object-fit: cover; border-radius: 0; }
  .pbs-print-body [data-pbs-video-play] { position: absolute; left: 50%; top: 50%; translate: -50% -50%; display: grid; place-items: center; width: 56px; height: 56px; padding-left: 3px; font-size: 20px; color: #fff; background: rgb(0 0 0 / 0.6); border: 1px solid rgb(255 255 255 / 0.5); border-radius: 50%; }
  .pbs-print-body figure[data-pbs-video] figcaption { font-size: 13px; color: var(--ink-2); }
  .pbs-print-toolbar { display: flex; justify-content: flex-end; gap: 8px; }
  @media print {
    @page { margin: 18mm 16mm; }
    html, body { background: #fff !important; color: #000 !important; }
    .pbs-print { padding: 0; max-width: none; color: #000; }
    .pbs-print-body blockquote { color: #333; border-color: #999; }
    .pbs-print-body pre, .pbs-print-body td, .pbs-print-body th { border-color: #999; }
    .pbs-print-hide, .pbs-print-toolbar { display: none !important; }
    .pbs-print-body h1, .pbs-print-body h2, .pbs-print-body h3 { break-after: avoid; }
    .pbs-print-body pre, .pbs-print-body table, .pbs-print-body img, .pbs-print-body blockquote { break-inside: avoid; }
    .pbs-print-body figure[data-pbs-video] { break-inside: avoid; max-width: 480px; }
    .pbs-print-body figure[data-pbs-video] a { border-color: #999; }
    .pbs-print-body figure[data-pbs-video] figcaption { color: #333; }
  }
`;

export default async function PrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const user = await getCurrentUser();
  const page = await requireDownload(user, id).catch((e) => (e instanceof AppError ? null : Promise.reject(e)));
  if (!page || page.deletedAt) notFound();
  const [self] = await pageSubtree(page.id, false);
  const html = await stateToHTML(await bodyFor(user, self?.state));
  const font = readPageOptions(page.pageOptions).font;
  const gallery = galleryCover(page.coverUrl);
  const t = await getTranslations("page.route");
  return (
    <main className="pbs-print" style={fontStack(font) ? { fontFamily: fontStack(font)! } : undefined}>
      <style>{CSS}</style>
      <div className="pbs-print-toolbar">
        <PrintButton />
      </div>
      {page.coverUrl ? <div className="pbs-print-cover" style={gallery ? { background: gallery.css } : { backgroundImage: `url(${page.coverUrl})`, backgroundPosition: `center ${page.coverPosition}%` }} /> : null}
      {page.iconEmoji ? <div className="text-page-icon">{page.iconEmoji}</div> : null}
      <h1 className="pbs-print-title">{page.title || t("untitled")}</h1>
      {/* BlockNote's HTML export of the page's own blocks: text is escaped by the exporter. */}
      <div className="pbs-print-body" dangerouslySetInnerHTML={{ __html: html }} />
    </main>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const page = await requirePage(await getCurrentUser(), id, "view").catch(() => null);
  const t = await getTranslations("page.route");
  return { title: page ? page.title || t("untitled") : t("notFound") };
}

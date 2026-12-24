/*
 * 7.3 MT-13 PDF export: the meeting as a clean print view, printed with the browser's "Save as PDF". Only the parts
 * the person's access allows are fetched (src/server/meetings/export.ts), so the file never holds more than the page.
 */
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PrintButton } from "@/components/page-tools/PrintButton";
import { MeetingError } from "@/server/meetings/core";
import { meetingExport } from "@/server/meetings/export";
import { getCurrentUser } from "@/server/session";

const CSS = `
  .pbs-print { max-width: 720px; margin: 0 auto; padding: 32px 24px 64px; color: var(--ink); font-size: 15px; line-height: 1.6; }
  .pbs-print h1 { font-size: 32px; line-height: 1.2; font-weight: 700; letter-spacing: -0.02em; margin: 8px 0 4px; }
  .pbs-print h2 { font-size: 18px; font-weight: 600; margin: 24px 0 6px; break-after: avoid; }
  .pbs-print .meta { color: var(--ink-2); font-size: 14px; margin: 2px 0; }
  .pbs-print ul { list-style: disc; padding-left: 22px; margin: 4px 0; } .pbs-print li { margin: 2px 0; }
  .pbs-print p { margin: 4px 0; }
  .pbs-print .line { display: grid; grid-template-columns: 48px 120px 1fr; gap: 8px; margin: 3px 0; font-size: 14px; break-inside: avoid; }
  .pbs-print .at { color: var(--ink-3); font-variant-numeric: tabular-nums; } .pbs-print .who { font-weight: 600; }
  .pbs-print-toolbar { display: flex; justify-content: flex-end; }
  @media print {
    @page { margin: 18mm 16mm; }
    html, body { background: #fff !important; color: #000 !important; }
    .pbs-print { padding: 0; max-width: none; color: #000; } .pbs-print .meta, .pbs-print .at { color: #333; }
    .pbs-print-hide, .pbs-print-toolbar { display: none !important; }
  }
`;

export default async function ExportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ transcript?: string | string[] }> }) {
  const { id } = await params;
  const transcript = (await searchParams)?.transcript === "1";
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const doc = await meetingExport(await getCurrentUser(), id, { transcript }).catch((e) => (e instanceof MeetingError ? null : Promise.reject(e)));
  if (!doc) notFound();
  return (
    <main className="pbs-print">
      <style>{CSS}</style>
      <div className="pbs-print-toolbar">
        <PrintButton auto={false} />
      </div>
      <h1>{doc.title}</h1>
      {doc.meta.map((m) => (
        <p key={m} className="meta">{m}</p>
      ))}
      {doc.sections.map((s, i) => (
        <section key={`${s.heading}${i}`}>
          <h2>{s.heading}</h2>
          {s.paragraphs?.map((p, j) => <p key={j}>{p}</p>)}
          {s.bullets ? <ul>{s.bullets.map((b, j) => <li key={j}>{b}</li>)}</ul> : null}
          {s.lines?.map((l, j) => (
            <div key={j} className="line"><span className="at">{l.at}</span><span className="who">{l.who}</span><span>{l.text}</span></div>
          ))}
        </section>
      ))}
    </main>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const doc = await meetingExport(await getCurrentUser(), id).catch(() => null);
  const t = await getTranslations("meetings.page");
  return { title: doc ? doc.title : t("notFound") };
}

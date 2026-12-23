import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { AppError } from "@/server/pages";
import { previewNav, previewPage, previewView, type Subject } from "@/server/preview-as-client";
import { getCurrentUser } from "@/server/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("workspace.preview");
  return { title: t("title"), robots: { index: false, follow: false } };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Q = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/**
 * 7.6 AC-13: what a client sees, as a static, read-only render. ?as=<client id> or ?company=<id>&pages=<id,id> (a draft share);
 * &page=<id> or &view=<view share id> picks one thing, else the client's list. No editor, no collab, nothing can be written.
 */
export default async function PreviewClientPage({ searchParams }: { searchParams: Promise<Q> }) {
  const q = await searchParams;
  const as = one(q.as);
  const company = one(q.company);
  const pageIds = (one(q.pages) ?? "").split(",").filter(Boolean);
  const draft = one(q.draft);
  const subject: Subject | null =
    as && UUID.test(as) ? { userId: as, ...(draft && UUID.test(draft) ? { draftPage: draft } : {}) } : company === "new" || (company && UUID.test(company)) ? { companyId: company === "new" ? null : company, pageIds } : null;
  if (!subject) notFound();
  const user = await getCurrentUser();
  const t = await getTranslations("workspace.preview");
  const yesNo = { yes: t("yes"), no: t("no") };
  const page = one(q.page);
  const view = one(q.view);
  const qs = (extra: string) => `/preview-client?${new URLSearchParams(as ? { as, ...(draft ? { draft } : {}) } : { company: company!, pages: pageIds.join(",") })}${extra}`;
  const run = async <T,>(f: () => Promise<T>) => f().catch((e) => (e instanceof AppError ? notFound() : Promise.reject(e)));

  let label = "";
  let body: React.ReactNode;
  if (page) {
    const p = await run(() => previewPage(user, subject, page));
    label = p?.as ?? "";
    body = !p ? (
      <p className="text-ink-3">{t("notShared")}</p>
    ) : (
      <article className="flex flex-col gap-3">
        <h1 className="text-[32px] font-semibold leading-[38px]">{[p.iconEmoji, p.title].filter(Boolean).join(" ")}</h1>
        {p.blocks.map((b, i) => (
          <p key={i} className="whitespace-pre-wrap">{b}</p>
        ))}
        {p.threads.length ? <h2 className="pt-4 text-sm font-medium text-ink-3">{t("comments")}</h2> : null}
        {p.threads.map((th) => (
          <ul key={th.id} className="rounded-md border border-line p-3">
            {th.comments.map((c, i) => (
              <li key={i} className="text-sm"><span className="font-medium">{c.by}</span> {c.text}</li>
            ))}
          </ul>
        ))}
      </article>
    );
  } else if (view) {
    const v = await run(() => previewView(user, subject, view));
    label = v.as;
    body = (
      <div className="flex flex-col gap-3">
        <h1 className="text-[26px] font-semibold">{v.table} · {v.name}</h1>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr>{v.fields.map((f) => <th key={f.id} className="border-b border-line px-2 py-1 text-left font-medium text-ink-3">{f.name}</th>)}</tr></thead>
            <tbody>
              {v.rows.map((r) => (
                <tr key={r.id}>{v.fields.map((f) => <td key={f.id} className="border-b border-line px-2 py-1">{cell(f, r.cells[f.id], yesNo)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-ink-3">{t("rows", { count: v.total })}</p>
      </div>
    );
  } else {
    const n = await run(() => previewNav(user, subject));
    label = n.as;
    body = (
      <ul className="flex flex-col gap-1">
        {n.pages.map((p) => (
          <li key={p.id}><a className="block min-h-11 rounded-md px-2 py-2.5 hover:bg-hover" href={qs(`&page=${p.id}`)}>{[p.iconEmoji, p.title].filter(Boolean).join(" ")}</a></li>
        ))}
        {n.views.map((v) => (
          <li key={v.id}><a className="block min-h-11 rounded-md px-2 py-2.5 hover:bg-hover" href={qs(`&view=${v.id}`)}>{v.label}</a></li>
        ))}
        {!n.pages.length && !n.views.length ? <li className="text-ink-3">{t("nothing")}</li> : null}
      </ul>
    );
  }
  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-16">
      <div className="preview-bar fixed inset-x-0 top-0 z-50 flex min-h-11 items-center justify-center gap-3 bg-ink px-3 text-sm text-canvas" role="status">
        <span className="truncate">{t("viewingAs", { name: label })}</span>
      </div>
      {body}
    </div>
  );
}

function cell(f: { type: string; options: { id: string; name: string }[] }, v: unknown, words: { yes: string; no: string }): string {
  if (v === null || v === undefined || typeof v === "object" && !Array.isArray(v) && !("state" in (v as object))) return "";
  const name = (id: unknown) => f.options.find((o) => o.id === id)?.name ?? "";
  if (f.type === "approval") return name((v as { state: string }).state);
  if (f.type === "select" || f.type === "status") return name(v);
  if (f.type === "multi_select") return Array.isArray(v) ? v.map(name).join(", ") : "";
  if (f.type === "checkbox") return v === true ? words.yes : words.no;
  return String(v);
}

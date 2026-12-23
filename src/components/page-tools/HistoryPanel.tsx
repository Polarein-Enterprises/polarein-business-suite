"use client";

/*
 * WS-10 page history: versions by time and author, a read-only preview, a side-by-side comparison of two
 * versions (src/lib/history-diff.ts), and Restore. Restore lands as a new change on the live document
 * (src/server/live-doc.ts), so everyone with the page open sees it at once.
 */
import { useTranslations } from "next-intl";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime, formatTime, type UserLocale } from "@/lib/format";
import { useEffect, useRef, useState, useTransition } from "react";
import { listPageVersions, previewPageVersion, restorePageVersion } from "@/server/page-tools";
import { diffBlocks, diffHTML } from "@/lib/history-diff";
import { listRowChanges, type RowChange } from "@/server/automations/history";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { errorText } from "@/lib/refusal";

type Version = Awaited<ReturnType<typeof listPageVersions>>[number];

/** Without `loc` and `todayAt`: English in the browser's locale (the sidebar row menu). Screens in the app use useFormatWhen. */
export const formatWhen = (iso: string, loc: UserLocale = { language: "en" }, todayAt = (time: string) => `Today, ${time}`) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? todayAt(formatTime(iso, loc, browserToday())) : formatDateTime(iso, loc, browserToday(), { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
};

export function useFormatWhen() {
  const t = useTranslations("page.history");
  const loc = useUserLocale();
  return (iso: string) => formatWhen(iso, loc, (time) => t("todayAt", { time }));
}

/** Preview inside a sandboxed frame (light or dark with the app's colour scheme): no scripts, and the page's own CSS can't leak in or out. */
export const frame = (html: string, empty = "This version is empty.") =>
  `<!doctype html><meta charset="utf-8"><style>:root{color-scheme:light dark}body{margin:0;padding:16px 20px;background:light-dark(#fff,#191a1e);color:light-dark(#1c1d22,#ededed);font:15px/1.6 system-ui,-apple-system,sans-serif}a{color:inherit}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid light-dark(#e3e4e8,#333);padding:4px 8px}pre,code{font-family:ui-monospace,Menlo,monospace;font-size:13px}blockquote{border-left:3px solid currentColor;margin:0;padding-left:12px;color:light-dark(#555,#bbb)}</style>${html || `<p style='color:#888'>${empty}</p>`}`;

/** A preview's top-level blocks, one HTML string each (lists come as one block: the export groups their items). */
const blocksOf = (html: string) => [...new DOMParser().parseFromString(html, "text/html").body.children].map((e) => e.outerHTML);

export function HistoryPanel({ pageId, open, onOpenChange, locked, canRestore = true }: { pageId: string; open: boolean; onOpenChange: (o: boolean) => void; locked: boolean; canRestore?: boolean }) {
  const t = useTranslations("page.history");
  const when = useFormatWhen();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [compare, setCompare] = useState(""); // another version to diff the selected one against
  const previews = useRef(new Map<string, Promise<string>>());
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [changes, setChanges] = useState<RowChange[]>([]);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    setError("");
    void listRowChanges(pageId).then(setChanges, () => setChanges([]));
    void listPageVersions(pageId).then((v) => {
      setVersions(v);
      setSelected((s) => s ?? v[0]?.id ?? null);
    });
  }, [open, pageId]);

  useEffect(() => {
    if (!selected) return setHtml(null);
    setHtml(null);
    let live = true;
    const preview = (id: string) => {
      let p = previews.current.get(id);
      if (!p) {
        p = previewPageVersion(id).then((r) => (r.ok ? r.data.html : Promise.reject(new Error(r.error))));
        previews.current.set(id, p);
        p.catch(() => previews.current.delete(id));
      }
      return p;
    };
    const a = versions?.find((v) => v.id === selected);
    const b = compare && compare !== selected ? versions?.find((v) => v.id === compare) : undefined;
    const job = a && b
      ? Promise.all([preview(a.id), preview(b.id)]).then(([ha, hb]) => {
          const [older, newer] = b.at < a.at ? [{ v: b, h: hb }, { v: a, h: ha }] : [{ v: a, h: ha }, { v: b, h: hb }];
          return diffHTML(diffBlocks(blocksOf(older.h), blocksOf(newer.h)), when(older.v.at), when(newer.v.at), (count) => (count ? t("changes", { count }) : t("noChanges")));
        })
      : preview(selected);
    job.then((h) => live && setHtml(h), (e: Error) => live && (setError(errorText(e, t("cantShow"))), setHtml(`<p style='color:#888'>${t("cantShow")}</p>`)));
    return () => void (live = false);
  }, [selected, compare, versions]);

  const restore = () =>
    start(async () => {
      const r = await restorePageVersion(selected!);
      if (!r.ok) return setError(r.error);
      onOpenChange(false);
    });

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("title")}
      description={t("note")}
      className="sm:w-[760px]"
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto self-center text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("close")}
          </Button>
          {canRestore ? (
            <Button variant="primary" disabled={!selected || pending || locked} onClick={restore} title={locked ? t("unlockFirst") : undefined}>
              {pending ? t("restoring") : t("restore")}
            </Button>
          ) : null}
        </>
      }
    >
      {versions && !versions.length ? (
        <p className="text-base text-ink-3">{t("none")}</p>
      ) : (
        <div className="grid h-full min-h-[360px] gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
          <ul aria-label={t("versions")} className="flex max-h-[60dvh] flex-col gap-px overflow-y-auto sm:max-h-none">
            {(versions ?? []).map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  aria-current={selected === v.id}
                  onClick={() => setSelected(v.id)}
                  className={cx("flex w-full min-w-0 flex-col items-start rounded-sm px-3 py-2 text-left transition-colors", selected === v.id ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-hover hover:text-ink")}
                >
                  <span className="num text-base">{when(v.at)}</span>
                  <span className="w-full truncate text-sm text-ink-3">{v.editors.length ? v.editors.join(", ") : t("unknownEditor")}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex min-h-[360px] flex-col rounded-md border border-line">
            {versions && versions.length > 1 ? (
              <label className="flex items-center gap-2 whitespace-nowrap border-b border-line px-3 py-2 text-sm text-ink-3">
                {t("compare")}
                <select value={compare} onChange={(e) => setCompare(e.target.value)} className={cx(fieldClass, "h-8 min-w-0 border-line-input px-2 text-base")}>
                  <option value="">{t("nothing")}</option>
                  {versions.filter((v) => v.id !== selected).map((v) => (
                    <option key={v.id} value={v.id}>
                      {when(v.at)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {html === null ? <p className="p-4 text-sm text-ink-3">{selected ? t("loading") : ""}</p> : <iframe title={t("preview")} sandbox="" srcDoc={frame(html, t("emptyVersion"))} className="min-h-[360px] w-full flex-1 rounded-md" />}
          </div>
        </div>
      )}
      {changes.length ? (
        <section className="mt-4">
          <h3 className="text-sm font-medium text-ink-3">{t("automatic")}</h3>
          <ul className="mt-1 flex max-h-40 flex-col overflow-y-auto">
            {changes.map((c) => (
              <li key={c.id} className="flex flex-wrap gap-x-2 py-1 text-base">
                <span className="num text-ink-3">{when(c.at)}</span>
                <span>{c.by}</span>
                <span className="text-ink-3">{c.created ? t("addedRow") : c.columns.join(", ")}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Sheet>
  );
}

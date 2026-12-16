"use client";

/*
 * WS-10 page history: versions by time and author, a read-only preview, a side-by-side comparison of two
 * versions (src/lib/history-diff.ts), and Restore. Restore lands as a new change on the live document
 * (src/server/live-doc.ts), so everyone with the page open sees it at once.
 */
import { useEffect, useRef, useState, useTransition } from "react";
import { listPageVersions, previewPageVersion, restorePageVersion } from "@/server/page-tools";
import { diffBlocks, diffHTML } from "@/lib/history-diff";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";

type Version = Awaited<ReturnType<typeof listPageVersions>>[number];

export const formatWhen = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Today, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : d.toLocaleString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
};

/** Preview inside a sandboxed frame (light or dark with the app's colour scheme): no scripts, and the page's own CSS can't leak in or out. */
export const frame = (html: string) =>
  `<!doctype html><meta charset="utf-8"><style>:root{color-scheme:light dark}body{margin:0;padding:16px 20px;background:light-dark(#fff,#191a1e);color:light-dark(#1c1d22,#ededed);font:15px/1.6 system-ui,-apple-system,sans-serif}a{color:inherit}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid light-dark(#e3e4e8,#333);padding:4px 8px}pre,code{font-family:ui-monospace,Menlo,monospace;font-size:13px}blockquote{border-left:3px solid currentColor;margin:0;padding-left:12px;color:light-dark(#555,#bbb)}</style>${html || "<p style='color:#888'>This version is empty.</p>"}`;

/** A preview's top-level blocks, one HTML string each (lists come as one block: the export groups their items). */
const blocksOf = (html: string) => [...new DOMParser().parseFromString(html, "text/html").body.children].map((e) => e.outerHTML);

export function HistoryPanel({ pageId, open, onOpenChange, locked }: { pageId: string; open: boolean; onOpenChange: (o: boolean) => void; locked: boolean }) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [compare, setCompare] = useState(""); // another version to diff the selected one against
  const previews = useRef(new Map<string, Promise<string>>());
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    setError("");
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
          return diffHTML(diffBlocks(blocksOf(older.h), blocksOf(newer.h)), formatWhen(older.v.at), formatWhen(newer.v.at));
        })
      : preview(selected);
    job.then((h) => live && setHtml(h), (e: Error) => live && (setError(e.message), setHtml("<p style='color:#888'>This version can't be shown.</p>")));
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
      title="Page history"
      description="A version is saved every 5 minutes while people edit, and when everyone leaves the page."
      className="sm:w-[760px]"
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto self-center text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button variant="primary" disabled={!selected || pending || locked} onClick={restore} title={locked ? "Unlock the page to restore a version" : undefined}>
            {pending ? "Restoring…" : "Restore this version"}
          </Button>
        </>
      }
    >
      {versions && !versions.length ? (
        <p className="text-base text-ink-3">No versions yet. Edit the page and one is saved within 5 minutes, or as soon as everyone leaves it.</p>
      ) : (
        <div className="grid h-full min-h-[360px] gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
          <ul aria-label="Versions" className="flex max-h-[60dvh] flex-col gap-px overflow-y-auto sm:max-h-none">
            {(versions ?? []).map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  aria-current={selected === v.id}
                  onClick={() => setSelected(v.id)}
                  className={cx("flex w-full min-w-0 flex-col items-start rounded-sm px-3 py-2 text-left transition-colors", selected === v.id ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-hover hover:text-ink")}
                >
                  <span className="num text-base">{formatWhen(v.at)}</span>
                  <span className="w-full truncate text-sm text-ink-3">{v.editors.length ? v.editors.join(", ") : "Unknown editor"}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex min-h-[360px] flex-col rounded-md border border-line">
            {versions && versions.length > 1 ? (
              <label className="flex items-center gap-2 whitespace-nowrap border-b border-line px-3 py-2 text-sm text-ink-3">
                Compare with
                <select value={compare} onChange={(e) => setCompare(e.target.value)} className={cx(fieldClass, "h-8 min-w-0 border-line-input px-2 text-base")}>
                  <option value="">Nothing (preview only)</option>
                  {versions.filter((v) => v.id !== selected).map((v) => (
                    <option key={v.id} value={v.id}>
                      {formatWhen(v.at)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {html === null ? <p className="p-4 text-sm text-ink-3">{selected ? "Loading preview…" : ""}</p> : <iframe title="Version preview" sandbox="" srcDoc={frame(html)} className="min-h-[360px] w-full flex-1 rounded-md" />}
          </div>
        </div>
      )}
    </Sheet>
  );
}

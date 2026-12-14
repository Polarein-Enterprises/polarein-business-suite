"use client";

/*
 * WS-10 page history: versions by time and author, a read-only preview, and Restore. Restore lands as a new
 * change on the live document (src/server/live-doc.ts), so everyone with the page open sees it at once.
 */
import { useEffect, useState, useTransition } from "react";
import { listPageVersions, previewPageVersion, restorePageVersion } from "@/server/page-tools";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";

type Version = Awaited<ReturnType<typeof listPageVersions>>[number];

export const formatWhen = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Today, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : d.toLocaleString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
};

/** Light-on-dark preview inside a sandboxed frame: no scripts, and the page's own CSS can't leak in or out. */
export const frame = (html: string) =>
  `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:16px 20px;background:#000;color:#ededed;font:15px/1.6 system-ui,-apple-system,sans-serif}a{color:inherit}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #333;padding:4px 8px}pre,code{font-family:ui-monospace,Menlo,monospace;font-size:13px}blockquote{border-left:2px solid #555;margin:0;padding-left:12px;color:#bbb}</style>${html || "<p style='color:#888'>This version is empty.</p>"}`;

export function HistoryPanel({ pageId, open, onOpenChange, locked }: { pageId: string; open: boolean; onOpenChange: (o: boolean) => void; locked: boolean }) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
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
    void previewPageVersion(selected).then((r) => live && (r.ok ? setHtml(r.data.html) : setError(r.error)));
    return () => void (live = false);
  }, [selected]);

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
            <p role="alert" className="mr-auto self-center text-sm text-off-track-ink">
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
          <ul aria-label="Versions" className="flex max-h-[60dvh] flex-col overflow-y-auto sm:max-h-none">
            {(versions ?? []).map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  aria-current={selected === v.id}
                  onClick={() => setSelected(v.id)}
                  className={cx("flex w-full flex-col items-start border-l py-2 pl-3 text-left", selected === v.id ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink")}
                >
                  <span className="num text-base">{formatWhen(v.at)}</span>
                  <span className="truncate text-sm text-ink-3">{v.editors.length ? v.editors.join(", ") : "Unknown editor"}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex min-h-[360px] flex-col rounded-md border border-line">
            {html === null ? <p className="p-4 text-sm text-ink-3">{selected ? "Loading preview…" : ""}</p> : <iframe title="Version preview" sandbox="" srcDoc={frame(html)} className="min-h-[360px] w-full flex-1 rounded-md" />}
          </div>
        </div>
      )}
    </Sheet>
  );
}

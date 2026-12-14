"use client";

/*
 * 5B Import from Notion (page ⋯ ▸ Import from Notion): Notion's "Markdown & CSV" export .zip into a chosen place.
 * The zip is read first (preview) to list its tables; ones that look like personal data (applicants, enquiries,
 * contacts…) start unticked with the reason, so they only come in if someone ticks them. Images and files go
 * through the uploads pipeline. Server: POST /api/pages/import, src/lib/notion-import.ts.
 * Mounted once by the page menu; openNotionImport() opens it.
 */
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { NotionTable } from "@/lib/notion-import";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Destinations, type Destination } from "./Destinations";

const EVENT = "pbs:notion-import";
export const openNotionImport = () => window.dispatchEvent(new Event(EVENT));
type Notify = (text: string) => void;

export function NotionImport({ pageId, notify }: { pageId: string; notify: Notify }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return open ? <NotionImportDialog pageId={pageId} notify={notify} onClose={() => setOpen(false)} /> : null;
}

function NotionImportDialog({ pageId, notify, onClose }: { pageId: string; notify: Notify; onClose: () => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ pages: number; tables: NotionTable[] } | null>(null);
  const [include, setInclude] = useState<Set<string>>(new Set());
  const [dest, setDest] = useState<Destination & { key: string }>({ key: pageId, parentId: pageId, teamspaceId: null, label: "this page" });
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const post = async (f: File, extra: Record<string, string>) => {
    const body = new FormData();
    body.append("file", f);
    if (dest.parentId) body.append("parentId", dest.parentId);
    else if (dest.teamspaceId) body.append("teamspaceId", dest.teamspaceId);
    for (const [k, v] of Object.entries(extra)) body.append(k, v);
    const res = await fetch("/api/pages/import", { method: "POST", body }).catch(() => null);
    return { ok: !!res?.ok, data: ((await res?.json().catch(() => null)) ?? {}) as { error?: string; notion?: boolean; pages?: number; tables?: NotionTable[]; id?: string; count?: number; skipped?: string[] } };
  };
  const choose = (f: File | null) => {
    setFile(f);
    setPreview(null);
    setError("");
    if (!f) return;
    start(async () => {
      const { ok, data } = await post(f, { preview: "1" });
      if (!ok) return setError(data.error ?? "Couldn't read the file. Try again.");
      if (!data.notion) return setError("This doesn't look like a Notion export. Use Import for Markdown files.");
      setPreview({ pages: data.pages ?? 0, tables: data.tables ?? [] });
      setInclude(new Set((data.tables ?? []).filter((t) => !t.personal).map((t) => t.key)));
    });
  };
  const submit = () =>
    start(async () => {
      const { ok, data } = await post(file!, { include: JSON.stringify([...include]) });
      if (!ok || !data.id) return setError(data.error ?? "Couldn't import the file. Try again.");
      onClose();
      const left = data.skipped?.length ? `; left out ${data.skipped.join(", ")}` : "";
      notify(`Imported ${data.count} page${data.count === 1 ? "" : "s"}${left}`);
      router.push(`/p/${data.id}`);
      router.refresh();
    });
  const toggle = (key: string, on: boolean) => setInclude((s) => (on ? new Set(s).add(key) : new Set([...s].filter((k) => k !== key))));

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Import from Notion"
      description="In Notion, choose ⋯ ▸ Export ▸ Markdown & CSV, with subpages and files, then pick the .zip here."
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto self-center text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={!preview || pending} onClick={submit}>
            {pending && preview ? "Importing…" : `Import into ${dest.label}`}
          </Button>
        </>
      }
    >
      <input
        type="file"
        accept=".zip,application/zip"
        aria-label="Notion export to import"
        onChange={(e) => choose(e.target.files?.[0] ?? null)}
        className="text-sm text-ink-2 file:mr-3 file:h-8 file:rounded-sm file:border file:border-line-strong file:bg-surface-raised file:px-3 file:text-sm file:font-medium file:text-ink file:shadow-xs hover:file:bg-hover"
      />
      {pending && !preview ? <p className="text-sm text-ink-3">Reading the export…</p> : null}
      {preview ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-ink-2">
            {preview.pages} page{preview.pages === 1 ? "" : "s"} found{preview.tables.length ? `, including ${preview.tables.length} table${preview.tables.length === 1 ? "" : "s"}. Each table comes in as a page listing its rows:` : "."}
          </p>
          {preview.tables.length ? (
            <ul className="flex max-h-48 flex-col overflow-y-auto border-y border-line">
              {preview.tables.map((t) => (
                <li key={t.key} className="border-b border-line last:border-b-0">
                  <label className="flex items-start gap-3 py-2">
                    <input type="checkbox" checked={include.has(t.key)} onChange={(e) => toggle(t.key, e.target.checked)} className="mt-0.5 size-4 accent-(--color-accent)" />
                    <span className="flex flex-col">
                      <span className="text-base text-ink">
                        {t.title} <span className="num text-sm text-ink-3">{t.rows.toLocaleString()} rows</span>
                      </span>
                      {t.personal ? <span className="text-sm text-warning-ink">Left out unless ticked: {t.reason}.</span> : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <p className="text-xs font-medium text-ink-3">Import into</p>
      <Destinations selected={dest.key} onSelect={(d) => setDest(d.parentId === pageId ? { ...d, label: "this page" } : d)} />
    </Dialog>
  );
}

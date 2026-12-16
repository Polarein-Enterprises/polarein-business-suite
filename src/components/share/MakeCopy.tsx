"use client";

/*
 * 7.1 Make a copy: the form (name "Copy of …", destination, include subpages / comments, "Share it with the same people") used
 * in the page menu's dialog and on the /p/<id>/copy screen. Server side: src/server/copy-actions.ts.
 */
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Destinations, type Destination } from "@/components/page-tools/Destinations";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { getCopyContext, makeCopy, type CopyContext } from "@/server/copy-actions";

const MINE: Destination = { parentId: null, teamspaceId: null, label: "My pages" };

export function MakeCopyForm({ pageId, onDone, onCancel }: { pageId: string; onDone?: () => void; onCancel: () => void }) {
  const router = useRouter();
  const [ctx, setCtx] = useState<CopyContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [dest, setDest] = useState<Destination>(MINE);
  const [picking, setPicking] = useState(false);
  const [subpages, setSubpages] = useState(true);
  const [comments, setComments] = useState(false);
  const [same, setSame] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    void getCopyContext(pageId).then((r) => {
      if (!r.ok) return setError(r.error);
      setCtx(r.data);
      setTitle(`Copy of ${r.data.title}`);
    });
  }, [pageId]);
  if (!ctx) return <p className="text-sm text-ink-3">{error ?? "Loading…"}</p>;
  const go = () =>
    start(async () => {
      setError(null);
      const r = await makeCopy(pageId, { title, destination: { parentId: dest.parentId, teamspaceId: dest.teamspaceId }, includeSubpages: subpages, includeComments: comments, shareWithSame: same });
      if (!r.ok) return setError(r.error);
      onDone?.();
      router.push(`/p/${r.data}`);
    });
  const check = (label: string, hint: string, on: boolean, set: (v: boolean) => void) => (
    <label className="flex items-start gap-2 text-sm text-ink-2">
      <input type="checkbox" className="mt-0.5 accent-accent" checked={on} onChange={(e) => set(e.target.checked)} />
      <span>
        {label}
        <span className="block text-xs text-ink-3">{hint}</span>
      </span>
    </label>
  );
  return (
    <div className="flex flex-col gap-3">
      <Field label="Name">{(f) => <Input {...f} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus onKeyDown={(e) => e.key === "Enter" && go()} />}</Field>
      {ctx.isRow ? (
        <p className="text-xs text-ink-3">A row's copy stays in the same table.</p>
      ) : picking ? (
        <Destinations onSelect={(d) => (setDest(d), setPicking(false))} selected={dest.parentId ?? dest.teamspaceId ?? "mine"} />
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink">Folder</span>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-ink-2">{dest.label}</span>
            <Button variant="secondary" size="sm" onClick={() => setPicking(true)}>
              Change
            </Button>
          </div>
        </div>
      )}
      {picking ? null : (
        <>
          {ctx.hasSubpages ? check(ctx.kind === "database" ? "Include rows" : "Include subpages", "Everything under this page comes along.", subpages, setSubpages) : null}
          {check("Include comments", "Comment threads and their highlights.", comments, setComments)}
          {ctx.canShareSame ? check("Share it with the same people", "Gives the copy the same people, roles and settings. You own the copy either way.", same, setSame) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" disabled={pending || !title.trim()} onClick={go}>
              Make a copy
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function MakeCopyDialog({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Make a copy" description="You will own the copy.">
      <MakeCopyForm pageId={pageId} onDone={onClose} onCancel={onClose} />
    </Dialog>
  );
}

/** The /p/<id>/copy screen's form: Cancel goes back to the page. */
export function CopyScreen({ pageId }: { pageId: string }) {
  const router = useRouter();
  return <MakeCopyForm pageId={pageId} onCancel={() => router.push(`/p/${pageId}`)} />;
}

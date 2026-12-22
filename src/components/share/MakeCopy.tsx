"use client";

/*
 * 7.1 Make a copy: the form (name "… (copy)", the original's place, destination, include subpages / comments, "Share it with the same people") used
 * in the page menu's dialog and on the /p/<id>/copy screen. Server side: src/server/copy-actions.ts.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { Destinations, type Destination } from "@/components/page-tools/Destinations";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { getCopyContext, makeCopy, type CopyContext } from "@/server/copy-actions";

const MINE: Destination = { parentId: null, teamspaceId: null, label: "My pages" };

export function MakeCopyForm({ pageId, onDone, onCancel, cta }: { pageId: string; onDone?: () => void; onCancel: () => void; cta?: string }) {
  const router = useRouter();
  const t = useTranslations("share.copy");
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
      setTitle(`${r.data.title} (copy)`);
      if (r.data.same) setDest(r.data.same);
    });
  }, [pageId]);
  if (!ctx) return <p className="text-sm text-ink-3">{error ?? t("loading")}</p>;
  const go = () =>
    start(async () => {
      setError(null);
      const r = await makeCopy(pageId, { title, destination: { parentId: dest.parentId, teamspaceId: dest.teamspaceId }, includeSubpages: subpages, includeComments: comments, shareWithSame: same });
      if (!r.ok) return setError(r.error);
      onDone?.();
      router.push(`/p/${r.data}`);
    });
  const destLabel = dest === MINE ? t("myPages") : dest.label;
  const check = (label: string, on: boolean, set: (v: boolean) => void) => (
    <label className="flex items-center gap-2 text-sm text-ink-2">
      <input type="checkbox" className="accent-accent" checked={on} onChange={(e) => set(e.target.checked)} />
      {label}
    </label>
  );
  return (
    <div className="flex flex-col gap-3">
      <Field label={t("name")}>{(f) => <Input {...f} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} onKeyDown={(e) => e.key === "Enter" && go()} />}</Field>
      {ctx.isRow ? null : picking ? (
        <Destinations onSelect={(d) => (setDest(d), setPicking(false))} selected={dest.parentId ?? dest.teamspaceId ?? "mine"} />
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-ink">{t("folder")}</span>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-ink-2">{ctx.same && dest === ctx.same ? t("samePlace", { label: destLabel }) : destLabel}</span>
            <Button variant="secondary" size="sm" onClick={() => setPicking(true)}>
              {t("change")}
            </Button>
          </div>
        </div>
      )}
      {picking ? null : (
        <>
          {ctx.hasSubpages ? check(ctx.kind === "database" ? t("includeRows") : t("includeSubpages"), subpages, setSubpages) : null}
          {check(t("includeComments"), comments, setComments)}
          {ctx.canShareSame ? check(t("shareSame"), same, setSame) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onCancel}>
              {t("cancel")}
            </Button>
            <Button variant="primary" autoFocus disabled={pending || !title.trim()} onClick={go}>
              {cta ?? t("duplicate")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function MakeCopyDialog({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const t = useTranslations("share.copy");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("duplicate")}>
      <MakeCopyForm pageId={pageId} onDone={onClose} onCancel={onClose} />
    </Dialog>
  );
}

/** The /p/<id>/copy screen's form: Cancel goes back to the page. */
export function CopyScreen({ pageId }: { pageId: string }) {
  const router = useRouter();
  const t = useTranslations("share.copy");
  return <MakeCopyForm pageId={pageId} cta={t("makeCopy")} onCancel={() => router.push(`/p/${pageId}`)} />;
}

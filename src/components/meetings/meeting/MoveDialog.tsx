"use client";

/* 7.3 Move a meeting to another context (plan 4.4, owner only): pick the place, see who gains and who loses access, confirm. */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { moveMeeting, previewMoveMeeting } from "@/server/meeting-actions";
import { ContextPicker, contextHint, contextInput, type ContextValue } from "../start/ContextPicker";
import type { Tr } from "../words";
import { act, type View } from "./shared";

type Who = { id: string; name: string }[];
type TeamspaceOption = { id: string; name: string; canAdd: boolean };

const current = (view: View, t: Tr): ContextValue => {
  const c = view.context;
  if (c.type === "teamspace" && c.teamspaceId) return { type: "teamspace", id: c.teamspaceId, name: c.name ?? t("teamspace") };
  if ((c.type === "page" || c.type === "client") && c.id) return { type: "page", id: c.id, title: c.name ?? t("page") };
  return { type: "personal" };
};
const same = (a: ContextValue, b: ContextValue) => a.type === b.type && (a.type === "personal" || (a as { id: string | null }).id === (b as { id: string | null }).id);

function People({ title, who }: { title: string; who: Who }) {
  const t = useTranslations("meetings.move");
  if (!who.length) return null;
  const shown = who.slice(0, 8);
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-sm font-medium text-ink">
        {title} <span className="num font-normal text-ink-3">({who.length})</span>
      </p>
      <p className="text-sm text-ink-2">
        {shown.map((p) => p.name || t("someone")).join(", ")}
        {who.length > shown.length ? t("more", { count: who.length - shown.length }) : ""}
      </p>
    </div>
  );
}

export function MoveDialog({ view, teamspaces, open, onOpenChange, fail, onDone }: { view: View; teamspaces: TeamspaceOption[]; open: boolean; onOpenChange: (o: boolean) => void; fail: (m: string) => void; onDone: () => void }) {
  const t = useTranslations("meetings.move");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("title")} description={t("keep")} className="max-w-lg">
      <MoveForm view={view} teamspaces={teamspaces} fail={fail} onClose={() => onOpenChange(false)} onDone={onDone} />
    </Dialog>
  );
}

function MoveForm({ view, teamspaces, fail, onClose, onDone }: { view: View; teamspaces: TeamspaceOption[]; fail: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("meetings.move");
  const tc = useTranslations("meetings.context");
  const start = current(view, t);
  const [target, setTarget] = useState<ContextValue>(start);
  const [preview, setPreview] = useState<{ gain: Who; lose: Who } | "loading" | null>(null);
  const [busy, setBusy] = useState(false);
  const input = contextInput(target);
  const unchanged = same(target, start);

  useEffect(() => {
    if (unchanged || !input) return void setPreview(null);
    let live = true;
    setPreview("loading");
    void act(previewMoveMeeting(view.id, { context: input }), fail).then((r) => live && setPreview(r ?? null));
    return () => void (live = false);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = async () => {
    if (!input || busy) return;
    setBusy(true);
    onClose(); // close at once; a failure shows as a message
    const r = await act(moveMeeting(view.id, { context: input }), fail);
    setBusy(false);
    if (r) onDone();
  };
  const none = preview && preview !== "loading" && !preview.gain.length && !preview.lose.length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium text-ink-2" htmlFor="move-to">{t("to")}</label>
        <ContextPicker id="move-to" value={target} onChange={setTarget} teamspaces={teamspaces} />
        <p className="text-sm text-ink-3">{contextHint(target, tc)}</p>
      </div>
      <div aria-live="polite" className="flex min-h-14 flex-col gap-3 border-t border-line-faint pt-3">
        {unchanged ? <p className="text-sm text-ink-3">{t("here")}</p> : null}
        {preview === "loading" ? <p className="text-sm text-ink-3">{t("checking")}</p> : null}
        {preview && preview !== "loading" ? (
          <>
            <People title={t("gain")} who={preview.gain} />
            <People title={t("lose")} who={preview.lose} />
            {none ? <p className="text-sm text-ink-3">{t("nobody")}</p> : null}
          </>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="ghost">{t("cancel")}</Button>
        </DialogClose>
        <Button variant="primary" disabled={unchanged || !input || busy || preview === "loading"} onClick={() => void move()}>
          {busy ? t("moving") : t("move")}
        </Button>
      </div>
    </div>
  );
}

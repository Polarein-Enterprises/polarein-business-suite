"use client";

/*
 * TB-2 logic 9: someone added to a person cell can't open the row, so whoever added them is asked whether to share it.
 * Nothing is shared without the button. The server answers only for someone who may share the row (row-assign.ts).
 */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { alertSharedAssignees, peopleWhoCantOpen } from "@/server/row-assign-actions";
import { invite } from "@/server/share-actions";

const EVENT = "pbs:row-assigned";
type Assigned = { rowId: string; userIds: string[] };

export function rowAssigned(rowId: string, userIds: string[]) {
  if (userIds.length) window.dispatchEvent(new CustomEvent<Assigned>(EVENT, { detail: { rowId, userIds } }));
}

export function ShareRowPrompt() {
  const t = useTranslations("database.cells");
  const [ask, setAsk] = useState<{ rowId: string; people: { id: string; name: string }[] } | null>(null);
  const [busy, start] = useTransition();
  const toast = useUndo(6000);
  useEffect(() => {
    const on = (e: Event) => {
      const { rowId, userIds } = (e as CustomEvent<Assigned>).detail;
      void peopleWhoCantOpen(rowId, userIds).then((people) => people.length && setAsk({ rowId, people }));
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const share = () =>
    start(async () => {
      const r = await invite(ask!.rowId, { principals: ask!.people.map((p) => ({ kind: "user" as const, id: p.id })), level: "edit" });
      if (r.ok) await alertSharedAssignees(ask!.rowId, ask!.people.map((p) => p.id));
      setAsk(null);
      toast.show(r.ok ? t("rowShared") : r.error);
    });
  return (
    <>
      <Dialog
        open={Boolean(ask)}
        onOpenChange={(o) => !o && setAsk(null)}
        title={ask ? t("cantOpen", { names: ask.people.map((p) => p.name).join(", "), count: ask.people.length }) : ""}
        footer={
          <>
            <DialogClose asChild>
              <Button variant="ghost" className="max-sm:min-h-11">
                {t("notNow")}
              </Button>
            </DialogClose>
            <Button loading={busy} className="max-sm:min-h-11" onClick={share}>
              {t("shareRow")}
            </Button>
          </>
        }
      />
      <UndoStatus status={toast.status} toast />
    </>
  );
}

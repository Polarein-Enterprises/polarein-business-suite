"use client";

/* 7.9 AU-13: what goes where the "+" was: a new step, or (on an empty way) a step already there. */
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { NODE_TYPES, type NodeType } from "@/lib/automations/types";

export function AddDialog({ join, onAdd, onJoin, onClose }: { join: { id: string; name: string }[]; onAdd: (type: NodeType) => void; onJoin: (id: string) => void; onClose: () => void }) {
  const t = useTranslations("workflows");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("editor.addHere")}>
      <div className="grid grid-cols-2 gap-2">
        {NODE_TYPES.filter((type) => type !== "trigger").map((type) => (
          <Button key={type} className="justify-start! max-sm:h-11" onClick={() => onAdd(type)}>
            {t(`type.${type}`)}
          </Button>
        ))}
      </div>
      {join.length ? (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-ink-3">{t("editor.join")}</span>
          <div className="flex flex-wrap gap-2">
            {join.map((s) => (
              <Button key={s.id} variant="ghost" className="max-sm:h-11" onClick={() => onJoin(s.id)}>
                {s.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

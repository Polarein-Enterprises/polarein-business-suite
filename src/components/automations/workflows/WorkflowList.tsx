"use client";

/* 7.9 AU-13: Settings ▸ Organisation ▸ Workflows. A row opens its workflow; everything about it is done there. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { reach } from "./safe";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { createWorkflow, listWorkflows } from "@/server/workflow-actions";

type Item = Extract<Awaited<ReturnType<typeof listWorkflows>>, { ok: true }>["data"][number];

export function WorkflowList({ workflows }: { workflows: Item[] }) {
  const t = useTranslations("workflows");
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-md font-semibold text-ink">{t("list.title")}</h2>
        <Button variant="primary" className="max-sm:h-11" onClick={() => setCreating(true)}>{t("list.new")}</Button>
      </div>
      {workflows.length === 0 ? <p className="py-8 text-center text-sm text-ink-3">{t("list.empty")}</p> : null}
      <ul className="flex flex-col">
        {workflows.map((w) => (
          <li key={w.id} className="border-b border-line-faint">
            <Link href={`/settings/organisation/workflows/${w.id}`} className="flex min-h-11 min-w-0 flex-col gap-0.5 rounded-sm px-2 py-2.5 transition-colors hover:bg-hover focus-visible:bg-hover">
              <span className="flex items-center gap-2">
                <span className="min-w-0 truncate text-base font-medium text-ink">{w.name}</span>
                <span className={cx("rounded-sm px-1.5 py-0.5 text-xs font-medium", w.stopped ? "bg-danger-soft text-danger-ink" : "bg-hover text-ink-2")}>{t(`status.${w.status}`)}</span>
              </span>
              {w.triggerKind ? <span className="text-sm text-ink-3">{t(`trigger.${w.triggerKind}`)}</span> : null}
              {w.stopped ? <span className="text-sm break-words text-danger-ink">{t("editor.stopped", { reason: w.stopped })}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
      {creating ? <NewDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function NewDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("workflows.list");
  const router = useRouter();
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const leave = useTranslations("workflows.editor");
  const mayLeave = () => !name.trim() || confirm(leave("leave"));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} beforeClose={mayLeave} title={t("new")}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await reach(createWorkflow(name), t("createFailed"));
            if (!r.ok) return setError(r.error);
            router.push(`/settings/organisation/workflows/${r.data.id}`);
          });
        }}
      >
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ink-3">
          {t("name")}
          <Input autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" className="max-sm:h-11" onClick={() => mayLeave() && onClose()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" className="max-sm:h-11" disabled={pending || !name.trim()}>{t("create")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

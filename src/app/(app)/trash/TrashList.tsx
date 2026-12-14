"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deletePageForever, restorePage } from "@/server/actions";
import { clearOfflineDocs } from "@/lib/offline-cleanup";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconPage } from "@/components/ui/icons";

type Row = { id: string; title: string; iconEmoji: string | null; deletedAt: string; teamspace: string | null };

export function TrashList({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState<Row | null>(null);
  return (
    <>
      <ul className="-mx-2 flex flex-col">
        {rows.map((r, i) => (
          <li key={r.id} style={{ "--i": i } as React.CSSProperties} className="enter flex flex-wrap items-center gap-x-3 gap-y-2 rounded-sm px-2 py-2.5 transition-colors hover:bg-hover">
            <span className="w-4 shrink-0 text-center text-sm">{r.iconEmoji ?? <IconPage size={15} className="inline text-ink-4" />}</span>
            <span className="flex min-w-0 flex-1 flex-col max-[639px]:basis-[calc(100%-28px)]">
              <span className="truncate text-base font-medium text-ink">{r.title || "Untitled"}</span>
              <span className="num truncate text-sm text-ink-3">
                {r.teamspace ?? "My pages"} · {new Date(r.deletedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
              </span>
            </span>
            <Button size="sm" className="max-[639px]:ml-7" disabled={pending} onClick={() => start(async () => void (await restorePage(r.id)))}>
              Restore
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirm(r)}>
              Delete forever
            </Button>
          </li>
        ))}
      </ul>
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Delete forever?"
        description={`"${confirm?.title || "Untitled"}" and its subpages will be deleted. This can't be undone.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await deletePageForever(confirm!.id);
                  if (r.ok) void clearOfflineDocs(r.data ?? [confirm!.id]);
                  setConfirm(null);
                  router.refresh();
                })
              }
            >
              Delete forever
            </Button>
          </>
        }
      />
    </>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { deletePageForever, restorePage } from "@/server/actions";
import { clearOfflineDocs } from "@/lib/offline-cleanup";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconPage } from "@/components/ui/icons";
import { formatDateTime } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";

type Row = { id: string; title: string; iconEmoji: string | null; deletedAt: string; teamspace: string | null };

export function TrashList({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const t = useTranslations("workspace.trash");
  const loc = useUserLocale();
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState<Row | null>(null);
  return (
    <>
      <ul className="-mx-2 flex flex-col">
        {rows.map((r, i) => (
          <li key={r.id} style={{ "--i": i } as React.CSSProperties} className="enter flex flex-wrap items-center gap-x-3 gap-y-2 rounded-sm px-2 py-2.5 transition-colors hover:bg-hover">
            <span className="w-4 shrink-0 text-center text-sm">{r.iconEmoji ?? <IconPage size={15} className="inline text-ink-4" />}</span>
            <span className="flex min-w-0 flex-1 flex-col max-[639px]:basis-[calc(100%-28px)]">
              <span className="truncate text-base font-medium text-ink">{r.title || t("untitled")}</span>
              <span className="num truncate text-sm text-ink-3">
                {r.teamspace ?? t("myPages")} · {formatDateTime(r.deletedAt, loc, { locale: "en-IN", timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone })}
              </span>
            </span>
            <Button size="sm" className="max-[639px]:ml-7" disabled={pending} onClick={() => start(async () => void (await restorePage(r.id)))}>
              {t("restore")}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirm(r)}>
              {t("deleteForever")}
            </Button>
          </li>
        ))}
      </ul>
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t("confirmTitle")}
        description={t("confirm", { title: confirm?.title || t("untitled") })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              {t("cancel")}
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
              {t("deleteForever")}
            </Button>
          </>
        }
      />
    </>
  );
}

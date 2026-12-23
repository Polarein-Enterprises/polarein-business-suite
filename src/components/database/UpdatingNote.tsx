"use client";

/* A big table's unfinished change (src/server/table-work.ts): still running, or stopped and waiting for Retry. */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { retryTableWork } from "@/server/database-actions";
import type { Updating } from "@/server/table-work";

export function UpdatingNote({ tableId, update, canRetry, className }: { tableId: string; update: Exclude<Updating, false>; canRetry: boolean; className: string }) {
  const t = useTranslations("database.page");
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <p role="status" className={`text-sm ${className}`}>
      {update.state === "working" ? t("updating") : canRetry && update.version ? t("updateStuckRestore", { version: update.version }) : t("updateStuck")}
      {update.state === "stuck" && canRetry ? (
        <button type="button" className="ml-2 min-h-6 underline underline-offset-2 disabled:opacity-50" disabled={busy} onClick={() => start(async () => void (await retryTableWork(tableId), router.refresh()))}>
          {t("updateRetry")}
        </button>
      ) : null}
    </p>
  );
}

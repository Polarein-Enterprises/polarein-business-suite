"use client";

/* A big table's unfinished change (src/server/table-work.ts): still running, or stopped and waiting for Retry. */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { retryTableWork } from "@/server/database-actions";

export function UpdatingNote({ tableId, state, canRetry, className }: { tableId: string; state: "working" | "stuck"; canRetry: boolean; className: string }) {
  const t = useTranslations("database.page");
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <p role="status" className={`text-sm ${className}`}>
      {t(state === "stuck" ? "updateStuck" : "updating")}
      {state === "stuck" && canRetry ? (
        <button type="button" className="ml-2 min-h-6 underline underline-offset-2 disabled:opacity-50" disabled={busy} onClick={() => start(async () => void (await retryTableWork(tableId), router.refresh()))}>
          {t("updateRetry")}
        </button>
      ) : null}
    </p>
  );
}

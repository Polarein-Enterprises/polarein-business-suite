"use client";

import * as Sentry from "@sentry/nextjs";
import { useTranslations } from "next-intl";
import { useEffect } from "react";

/** An error while rendering a page inside the app shell: reported to Sentry, with a retry. The sidebar and top bar stay. */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("workspace.error");
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  return (
    <div className="mx-auto flex max-w-md flex-col items-start gap-3 px-6 py-24">
      <h1 className="text-xl font-semibold text-ink">{t("title")}</h1>
      <p className="text-base text-ink-2">{t("body")}</p>
      <button type="button" onClick={reset} className="h-8 rounded-sm border border-line-strong bg-surface-raised px-3 text-sm font-medium text-ink hover:bg-hover">
        {t("retry")}
      </button>
    </div>
  );
}

"use client";

/*
 * 7.8 GP-10: a settings page that fails shows this in its own column; the menu beside it (the layout) keeps working.
 * Next clears it on the next navigation.
 */
import * as Sentry from "@sentry/nextjs";
import { useTranslations } from "next-intl";
import { useContext, useEffect } from "react";
import { SupportContact } from "@/components/settings/SettingsNav";
import { Button } from "@/components/ui/Button";

export default function SettingsError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const t = useTranslations("shell.settings");
  const support = useContext(SupportContact);
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <p className="text-base text-ink">{t("failed")}</p>
      {support ? <p className="text-sm break-words text-ink-3">{t("help", { contact: support })}</p> : null}
      <Button onClick={retry}>{t("retry")}</Button>
    </div>
  );
}

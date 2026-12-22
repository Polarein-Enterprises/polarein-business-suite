"use client";
/* 7.3 an organisation admin opening a meeting they can't see: only "Take over this meeting" (written to the admin log). */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { takeOverMeeting } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";

export function TakeOver({ meetingId }: { meetingId: string }) {
  const t = useTranslations("meetings.takeOver");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto flex max-w-[480px] flex-col gap-3 pt-16">
      <h1 className="text-title font-bold text-ink">{t("title")}</h1>
      <p className="text-base text-ink-2">{t("body")}</p>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <Button
        variant="primary"
        className="w-fit"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await takeOverMeeting(meetingId);
          setBusy(false);
          if (r.ok) router.refresh();
          else setError(r.error);
        }}
      >
        {t("button")}
      </Button>
    </div>
  );
}

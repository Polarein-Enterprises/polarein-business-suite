"use client";

/* 7.1 Request access: what someone without access sees at /p/<id>. Sends an Inbox request to the owner and sharers (src/server/access-actions.ts). */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Input";
import { requestAccess } from "@/server/access-actions";

export function NoAccess({ pageId, ownerName, requested }: { pageId: string; ownerName: string | null; requested: boolean }) {
  const t = useTranslations("share.request");
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(requested);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <main className="mx-auto flex w-full max-w-[460px] flex-col gap-4 px-4 py-20">
      <h1 className="text-xl font-semibold text-ink">{t("title")}</h1>
      <p className="text-base text-ink-2">
        {ownerName ? t("askOwner", { name: ownerName }) : t("ask")}
      </p>
      {sent ? (
        <p role="status" className="rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">
          {t("sent")}
        </p>
      ) : (
        <>
          <Textarea aria-label={t("message")} placeholder={t("message")} rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <div>
            <Button
              variant="primary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await requestAccess(pageId, message);
                  if (r.ok) setSent(true);
                  else setError(r.error);
                })
              }
            >
              {t("button")}
            </Button>
          </div>
        </>
      )}
    </main>
  );
}

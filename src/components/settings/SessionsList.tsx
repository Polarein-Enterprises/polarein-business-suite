"use client";

/* Settings ▸ Sessions and devices: every active session of the signed-in email, this browser first. */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime, formatRelative } from "@/lib/format";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { logOutOtherSessions, logOutSession, type SessionRow } from "@/server/session-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";

/** The browser's own locale and zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions();

export function SessionsList({ rows }: { rows: SessionRow[] }) {
  const t = useTranslations("settings.sessions");
  const loc = useUserLocale();
  const when = (iso: string) => formatDateTime(iso, loc, here(), { dateStyle: "medium", timeStyle: "short" });
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = rows.filter((r) => !r.current).length;

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? t("couldntLogOut")));
      setConfirm(false);
      router.refresh();
    });

  return (
    <section aria-label={t("sessionsAndDevices")} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2">
          {t.rich("signedInOn", { count: rows.length, strong: (chunks) => <strong className="font-semibold text-ink">{chunks}</strong> })}
        </p>
        <Button size="sm" variant="secondary" disabled={!others || pending} onClick={() => setConfirm(true)}>
          {t("logOutOfAll")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-ink">{r.device}</span>
                {r.current ? <span className="rounded-sm bg-accent-soft px-1.5 py-px text-xs font-medium text-accent-text">{t("thisDevice")}</span> : null}
              </div>
              <p className="text-xs text-ink-3" suppressHydrationWarning>
                {t("sessionLine", { kind: t(`kind.${r.kind}`), ip: r.ip ?? t("locationUnknown"), signedIn: when(r.signedInAt), active: r.current ? t("now") : formatRelative(r.lastActive, loc, Date.now()) })}
              </p>
            </div>
            {r.current ? null : (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => logOutSession(r.id))} aria-label={t("logOutDevice", { device: r.device })}>
                {t("logOut")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("logOutOfAll2")}
        description={t("othersWillBeSignedOut", { count: others })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              {t("cancel")}
            </Button>
            <Button variant="danger" disabled={pending} onClick={() => run(logOutOtherSessions)}>
              {t("logOutOthers")}
            </Button>
          </>
        }
      />
    </section>
  );
}

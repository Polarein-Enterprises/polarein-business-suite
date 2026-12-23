"use client";
/*
 * 7.3 MT-23 Polarein Notetaker on the meeting page: the bot's state (joining, waiting in the lobby, in the call, left,
 * couldn't join), the meeting's own switch, Retry and Remove notetaker. In-person and phone meetings show nothing.
 * Server: src/server/meetings/notetaker.ts. While the bot is on its way or in the call the page refreshes every 8 s.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconNotetaker } from "@/components/ui/icons";
import { Switch } from "@/components/ui/Switch";
import { removeNotetaker, retryNotetaker, setNotetaker } from "@/server/meeting-actions";
import { useUserLocale } from "@/i18n/user-locale";
import { act, fmtTime, type View } from "./shared";

const TONE: Record<string, string> = { requested: "bg-accent animate-pulse", lobby: "bg-warning animate-pulse", in_call: "bg-success", left: "bg-ink-4", failed: "bg-danger", removed: "bg-ink-4", skipped: "bg-ink-4" };

export function Notetaker({ view, onChanged, fail }: { view: View; onChanged: () => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.notetaker");
  const loc = useUserLocale();
  const router = useRouter();
  const n = view.meeting.notetaker;
  const canEdit = view.level === "edit" || view.level === "full";
  const open = ["scheduled", "recording", "paused"].includes(view.meeting.status);
  const live = view.meeting.status === "recording" || view.meeting.status === "paused" || view.meeting.status === "scheduled";
  const [busy, setBusy] = useState(false);
  const active = n.state === "requested" || n.state === "lobby" || n.state === "in_call";
  useEffect(() => {
    if (!active) return;
    const i = setInterval(() => router.refresh(), 8000);
    return () => clearInterval(i);
  }, [active, router]);
  if (!n.eligible || (!canEdit && !n.state)) return null;
  const run = async (fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>) => {
    setBusy(true);
    const r = await act(fn(), fail);
    setBusy(false);
    if (r !== undefined) onChanged();
  };
  return (
    <section aria-label={n.name} className="flex flex-col gap-3 rounded-md border border-line bg-surface-raised p-4">
      {/* The switch sits on the title's line; the state and the buttons that act on it share the line under it. */}
      <div className="flex min-h-7 items-center gap-2">
        <IconNotetaker size={18} className="shrink-0 text-ink-3" />
        <h3 className="min-w-0 flex-1 truncate text-md font-semibold text-ink">{n.name}</h3>
        {canEdit && open ? <Switch checked={n.enabled} disabled={busy} aria-label={t("joins", { name: n.name })} onChange={(e) => void run(() => setNotetaker(view.id, e.target.checked))} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
        {n.label ? (
          <span role="status" className="flex items-center gap-1.5 text-sm text-ink-2">
            <span aria-hidden className={cx("size-2 rounded-full", TONE[n.state!])} />
            {n.state === "in_call" && view.meeting.status === "recording" ? t("joinedTranscribing") : n.state === "left" && view.meeting.status === "processing" ? t("endedWriting") : t(`state.${n.state}`)}
          </span>
        ) : n.reason ? (
          <span className="text-sm text-ink-3">{n.reason}</span>
        ) : view.meeting.status === "scheduled" ? (
          <span className="text-sm text-ink-3">{view.meeting.options.autoTranscribe ? t("joinsAt", { time: fmtTime(view.meeting.heldAt, view.timeZone, loc) }) : t("joinsBefore")}</span>
        ) : null}
        {n.canRemove && canEdit ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => removeNotetaker(view.id))}>{t("remove")}</Button> : null}
        {n.canRetry && canEdit && n.state && n.state !== "skipped" ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => retryNotetaker(view.id))}>{t("retry")}</Button> : null}
        {n.canRetry && canEdit && !n.state && live ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => retryNotetaker(view.id))}>{t("sendNow")}</Button> : null}
      </div>
      {n.error && n.state === "failed" ? <p role="alert" className="text-sm text-danger-ink">{n.error}</p> : null}
      {n.announcedAt ? <p className="text-sm text-ink-3">{t("announced", { time: fmtTime(n.announcedAt, view.timeZone, loc) })}</p> : null}
    </section>
  );
}

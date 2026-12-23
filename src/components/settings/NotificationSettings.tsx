"use client";

/*
 * 7.7 SN-5 to SN-9, SN-13: Settings ▸ Notifications, below the settings that were already there: which alerts reach this person by push and
 * by email, when email waits, the daily digest, push devices and the pages they follow. Server: notification-prefs-actions.ts, follow-actions.ts.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatTime } from "@/lib/format";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Input, selectClass } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { CATEGORIES, type NotifyCategory } from "@/lib/notify/categories";
import { EMAIL_DELAY_CHOICES } from "@/lib/notify/delivery";
import { listFollows, setFollow } from "@/server/follow-actions";
import { getNotificationPreferences, previewDigest, resetNotificationPreferences, sendTestEmail, updateNotificationPreferences, type NotificationPrefs, type NotificationPrefsPatch } from "@/server/notification-prefs-actions";
import { PushDevices } from "./PushDevices";
import { errorText } from "@/lib/refusal";

const h2 = "text-sm font-semibold text-ink";
const row = "flex min-h-11 items-center gap-3 text-sm text-ink";

export function NotificationSettings() {
  const t = useTranslations("settings.notifications");
  const loc = useUserLocale();
  const delay = (m: number) => (m < 60 ? t("minutes", { count: m }) : m === 60 ? t("oneHour") : t("hours", { count: m / 60 }));
  const msg = (e: unknown) => errorText(e, t("somethingWentWrong"));
  const hourLabel = (h: number) => formatTime(`2000-01-01T${String(h).padStart(2, "0")}:00`, loc, { locale: "en-IN", timeZone: "UTC" });
  const [p, setP] = useState<NotificationPrefs | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [digest, setDigest] = useState<Awaited<ReturnType<typeof previewDigest>>["digest"] | undefined>();
  const [pending, start] = useTransition();

  useEffect(() => {
    getNotificationPreferences().then(setP, (e) => setNote(msg(e)));
  }, []);
  const run = (fn: () => Promise<string | void>) =>
    start(async () => {
      try {
        setNote((await fn()) ?? null);
      } catch (e) {
        setNote(msg(e));
      }
    });
  const save = (patch: NotificationPrefsPatch) => run(async () => void setP(await updateNotificationPreferences(patch)));
  if (!p) return <p role="status" className="text-sm text-ink-3">{note ?? t("loading")}</p>;
  const mail = p.emailAvailable;

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <p role="status" aria-live="polite" className={cx("min-h-5 text-sm text-ink-2", !note && "sr-only")}>
        {note}
      </p>

      <section aria-labelledby="np-h" className="flex flex-col gap-2">
        <div className="flex min-h-11 items-center gap-3">
          <h3 id="np-h" className={h2}>
            {t("alerts")}
          </h3>
          <Button size="sm" variant="ghost" className="ml-auto max-sm:h-11" disabled={pending} onClick={() => run(async () => void setP(await resetNotificationPreferences()))}>
            {t("resetToDefaults")}
          </Button>
        </div>
        <div role="table" aria-label={t("alertsByKind")} className="divide-y divide-line border-y border-line">
          <div role="row" className="grid grid-cols-[1fr_64px_64px] items-center py-1.5 text-xs font-medium text-ink-3">
            <span role="columnheader">{t("kind")}</span>
            <span role="columnheader">{t("push")}</span>
            <span role="columnheader" title={mail ? undefined : t("emailIsntSetUpAsk")}>{t("email")}</span>
          </div>
          {CATEGORIES.map((c) => (
            <div role="row" key={c} className="grid min-h-11 grid-cols-[1fr_64px_64px] items-center text-sm text-ink">
              <span role="cell">{t(`category.${c}`)}</span>
              <span role="cell">
                <Switch checked={p.categories[c].push} disabled={pending} aria-label={t("byPush", { label: t(`category.${c}`) })} onChange={(e) => save({ categories: { [c]: { push: e.target.checked } } })} />
              </span>
              <span role="cell">
                <Switch checked={p.categories[c].email} disabled={pending || !mail} aria-label={t("byEmail", { label: t(`category.${c}`) })} onChange={(e) => save({ categories: { [c]: { email: e.target.checked } } })} />
              </span>
            </div>
          ))}
        </div>
        <label className={row}>
          <Switch checked={p.pushHideTitles} disabled={pending} onChange={(e) => save({ pushHideTitles: e.target.checked })} />
          {t("hidePageTitlesIn")}
        </label>
        {mail ? (
          <label className={row}>
            {t("emailMeAfter")}
            <select
              className={cx(selectClass, "w-36")}
              aria-label={t("emailDelay")}
              disabled={pending}
              value={p.emailDelayMinutes ?? "never"}
              onChange={(e) => save({ emailDelayMinutes: e.target.value === "never" ? null : Number(e.target.value) })}
            >
              {EMAIL_DELAY_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {delay(m)}
                </option>
              ))}
              <option value="never">{t("never")}</option>
            </select>
            <span className="text-ink-3">{t("unread")}</span>
          </label>
        ) : (
          <p className="text-sm text-ink-3">{t("emailIsntSetUp")}</p>
        )}
      </section>

      {mail ? (
        <section aria-labelledby="dg-h" className="flex flex-col gap-2">
          <h3 id="dg-h" className={h2}>
            {t("dailyDigest")}
          </h3>
          <label className={row}>
            <Switch checked={p.digestEnabled} disabled={pending} onChange={(e) => save({ digestEnabled: e.target.checked })} />
            {t("sendADailyDigest")}
          </label>
          {p.digestEnabled ? (
            <>
              <label className={row}>
                {t("at")}
                <select className={cx(selectClass, "w-28")} aria-label={t("digestTime")} disabled={pending} value={p.digestHour} onChange={(e) => save({ digestHour: Number(e.target.value) })}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={row}>
                <Switch checked={p.digestWeekdaysOnly} disabled={pending} onChange={(e) => save({ digestWeekdaysOnly: e.target.checked })} />
                {t("weekdaysOnly")}
              </label>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" className="max-sm:h-11" disabled={pending} onClick={() => run(async () => void setDigest((await previewDigest()).digest))}>
              {t("previewDigest")}
            </Button>
            <Button size="sm" variant="secondary" className="max-sm:h-11" disabled={pending} onClick={() => run(async () => ((await sendTestEmail()).status === "sent" ? t("testEmailSent") : t("testEmailLogged")))}>
              {t("sendTestEmail")}
            </Button>
          </div>
          {digest === null ? <p className="text-sm text-ink-3">{t("nothingToReportYet")}</p> : null}
          {digest ? (
            <div className="flex flex-col gap-2 rounded-md bg-surface-2 p-3 text-sm">
              {digest.groups.map((g) => (
                <div key={g.teamspace}>
                  <span className="font-medium text-ink">{g.teamspace}</span>
                  <ul className="list-disc pl-5 text-ink-2">
                    {g.lines.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {digest.more ? <span className="text-ink-3">{t("andMore", { count: digest.more })}</span> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <PushDevices />
      <Following />
    </div>
  );
}

type Item = Awaited<ReturnType<typeof listFollows>>["items"][number];

/** The pages I follow or muted, newest first, with "Stop following". */
function Following() {
  const t = useTranslations("settings.notifications");
  const [items, setItems] = useState<Item[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => listFollows({ q }).then((r) => live && (setItems(r.items), setNext(r.nextCursor), setLoaded(true)), () => live && setLoaded(true)), q ? 250 : 0);
    return () => (live = false, clearTimeout(t));
  }, [q]);
  const more = () => start(async () => void (await listFollows({ q, cursor: next }).then((r) => (setItems((x) => [...x, ...r.items]), setNext(r.nextCursor)))));
  const stop = (pageId: string) =>
    start(async () => {
      await setFollow(pageId, "not_following");
      setItems((x) => x.filter((i) => i.pageId !== pageId));
    });

  return (
    <section aria-labelledby="fl-h" className="flex flex-col gap-3">
      <div className="flex min-h-11 flex-wrap items-center gap-3">
        <h3 id="fl-h" className={h2}>
          {t("following")}
        </h3>
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchPages")} aria-label={t("searchFollowedPages")} className="ml-auto h-8 w-48 max-sm:h-11" />
      </div>
      {loaded && !items.length ? <p className="text-sm text-ink-3">{q ? t("noPagesMatch") : t("notFollowingAny")}</p> : null}
      {items.length ? (
        <ul className="divide-y divide-line border-y border-line">
          {items.map((i) => (
            <li key={i.pageId} className="flex min-h-11 items-center gap-3 text-sm">
              <a href={`/p/${i.pageId}`} className="min-w-0 flex-1 truncate font-medium text-ink hover:underline">
                {i.title || t("untitled")}
              </a>
              {i.mode === "muted" ? <span className="text-xs text-ink-3">{t("muted")}</span> : null}
              <Button size="sm" variant="ghost" className="max-sm:h-11" disabled={pending} onClick={() => stop(i.pageId)}>
                {t("stopFollowing")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {next ? (
        <Button size="sm" variant="secondary" className="w-fit max-sm:h-11" disabled={pending} onClick={more}>
          {t("showMore")}
        </Button>
      ) : null}
    </section>
  );
}

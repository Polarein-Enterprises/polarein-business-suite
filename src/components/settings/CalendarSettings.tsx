"use client";

/*
 * Settings ▸ Organisation ▸ Calendar (PBS-7.4.5, Admin only; the page is already gated): the firm's shared Google calendars that
 * table dates are pushed to. Create, Edit sharing, Check now, Take over (when the owner left), Remove; below each, the tables
 * pushing to it (those the Admin can open) with Push status and Push settings. Server: src/server/calendar-push-actions.ts.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime } from "@/lib/format";
import { useCallback, useEffect, useState, useTransition } from "react";
import { PushDialog, type PushSourceInfo } from "@/components/calendar/PushDialog";
import { PushStatus } from "@/components/calendar/PushStatus";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Skeleton } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconMore, IconPlus, IconWarning } from "@/components/ui/icons";
import { checkPushCalendarNowAction, createPushCalendarAction, listPushCalendarsAction, listPushingSourcesAction, removePushCalendarAction, takeOverPushCalendarAction, updatePushCalendarAction } from "@/server/calendar-push-actions";

type Card = Extract<Awaited<ReturnType<typeof listPushCalendarsAction>>, { ok: true }>["data"][number];
type Src = Extract<Awaited<ReturnType<typeof listPushingSourcesAction>>, { ok: true }>["data"][number];
type Form = { id: string | null; name: string; shareMode: "domain" | "people"; emails: string };

const STATE: Record<string, { tone: string }> = {
  active: { tone: "bg-success-soft text-success-ink" },
  owner_lost: { tone: "bg-warning-soft text-warning-ink" },
  missing_in_google: { tone: "bg-danger-soft text-danger-ink" },
  error: { tone: "bg-danger-soft text-danger-ink" },
};
/** The browser's own locale and zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions();

export function CalendarSettings() {
  const t = useTranslations("settings.calendar");
  const loc = useUserLocale();
  const sharing = (c: Card) => (c.shareMode === "people" ? t("people", { count: c.emails?.length ?? 0 }) : t("everyoneInDomain"));
  const when = (iso?: string | null) => (iso ? formatDateTime(iso, loc, { locale: "en-GB", timeZone: here().timeZone }, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : t("notYet"));
  const [cards, setCards] = useState<Card[] | null>(null);
  const [sources, setSources] = useState<Src[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "remove" | "takeover"; card: Card } | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [push, setPush] = useState<{ src: Src; view: "status" | "settings" } | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const [a, b] = await Promise.all([listPushCalendarsAction(), listPushingSourcesAction()]);
    if (a.ok) setCards(a.data);
    else setError(a.error);
    if (b.ok) setSources(b.data);
  }, []);
  useEffect(() => void load(), [load]);

  const run = (f: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, done?: (d: never) => string | null) =>
    start(async () => {
      setError(null);
      setNote(null);
      const r = await f();
      if (!r.ok) return setError(r.error);
      setForm(null);
      setConfirm(null);
      if (done) setNote(done(r.data as never));
      await load();
    });

  const save = () => {
    if (!form) return;
    const emails = form.emails.split(/[\s,;]+/).filter(Boolean);
    const input = { name: form.name, shareMode: form.shareMode, emails };
    run(() => (form.id ? updatePushCalendarAction(form.id, input) : createPushCalendarAction(input)));
  };

  return (
    <section aria-labelledby="cal-settings" className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h2 id="cal-settings" className="text-md font-semibold text-ink">
          {t("sharedCalendars")}
        </h2>
        <Button variant="primary" icon={<IconPlus size={16} />} onClick={() => setForm({ id: null, name: "Workspace deadlines", shareMode: "domain", emails: "" })}>
          {t("createSharedCalendar")}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="flex items-start gap-2 text-sm text-danger-ink">
          <IconWarning size={15} className="mt-0.5 shrink-0" />
          {error}
        </p>
      ) : null}
      {note ? (
        <p role="status" className="text-sm text-success-ink">
          {note}
        </p>
      ) : null}

      {cards === null ? (
        <Skeleton className="h-24 w-full" />
      ) : cards.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-sm text-ink-3">{t("noSharedCalendarsYet")}</div>
      ) : (
        <ul className="flex flex-col gap-3">
          {cards.map((c) => {
            const state = STATE[c.status] ? c.status : "error";
            const st = STATE[state]!;
            const mine = sources.filter((s) => s.pushCalendarId === c.id);
            return (
              <li key={c.id} className="flex flex-col gap-3 rounded-lg border border-line p-4">
                <div className="flex items-start gap-3">
                  <ServiceLogo id="google_calendar" size={28} decorative />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-base font-medium text-ink">{c.name}</span>
                      <span className={cx("rounded-full px-2 py-0.5 text-xs font-medium", st.tone)}>{t(`state.${state}`)}</span>
                    </div>
                    <p className="text-sm text-ink-3">
                      {t("cardLine", { sharing: sharing(c), count: c.sources ?? 0, name: c.ownerName ?? t("none"), when: when(c.lastReconciledAt) })}
                    </p>
                    {c.statusReason ? <p className="text-sm text-danger-ink">{c.statusReason}</p> : null}
                  </div>
                  <Popover
                    open={menu === c.id}
                    onOpenChange={(o) => setMenu(o ? c.id : null)}
                    align="end"
                    className="w-52 p-1"
                    trigger={<IconButton label={t("calendarActions")} icon={<IconMore size={18} />} />}
                  >
                    <div role="menu" className="flex flex-col">
                      {[
                        [t("editSharing"), () => setForm({ id: c.id, name: c.name, shareMode: c.shareMode ?? "domain", emails: (c.emails ?? []).join("\n") })],
                        [t("checkNow"), () => run(() => checkPushCalendarNowAction(c.id), (d: { checked: number; fixed: number; missing: number }) => t("checkResult", { checked: d.checked, fixed: d.fixed, missing: d.missing }))],
                        ...(c.status === "owner_lost" || c.status === "error" ? [[t("takeOver"), () => setConfirm({ kind: "takeover", card: c })] as const] : []),
                        [t("remove"), () => setConfirm({ kind: "remove", card: c })],
                      ].map(([label, fn]) => (
                        <button key={label as string} role="menuitem" className={cx("flex h-9 items-center rounded-sm px-2.5 text-left text-sm hover:bg-hover max-[767px]:h-11 max-[767px]:text-base", label === t("remove") ? "text-danger-ink" : "text-ink")} onClick={() => (setMenu(null), (fn as () => void)())}>
                          {label as string}
                        </button>
                      ))}
                    </div>
                  </Popover>
                </div>
                {mine.length ? (
                  <ul className="flex flex-col border-t border-line-faint pt-1">
                    {mine.map((s) => (
                      <li key={s.id} className="flex items-center gap-2 py-1.5 text-sm">
                        <span className="min-w-0 flex-1 truncate text-ink">{s.name}</span>
                        <Button size="sm" variant="ghost" onClick={() => setPush({ src: s, view: "status" })}>
                          {t("pushStatus")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setPush({ src: s, view: "settings" })}>
                          {t("settings")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={!!form}
        onOpenChange={(o) => !o && setForm(null)}
        title={form?.id ? t("editSharing") : t("createSharedCalendar")}
        footer={
          <>
            <Button onClick={() => setForm(null)}>{t("cancel")}</Button>
            <Button variant="primary" onClick={save} disabled={pending || !form?.name.trim()}>
              {form?.id ? t("save") : t("create")}
            </Button>
          </>
        }
      >
        {form ? (
          <div className="flex flex-col gap-4">
            <Field label={t("name")}>{(p) => <Input {...p} value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium text-ink-2">{t("whoCanReadIt")}</legend>
              {([["domain", t("everyoneInDomain")], ["people", t("onlyChosenPeople")]] as const).map(([v, label]) => (
                <label key={v} className="flex min-h-8 cursor-pointer items-center gap-2.5 text-base text-ink min-[768px]:text-sm">
                  <input type="radio" name="share-mode" className="size-4 accent-(--accent)" checked={form.shareMode === v} onChange={() => setForm({ ...form, shareMode: v })} />
                  {label}
                </label>
              ))}
            </fieldset>
            {form.shareMode === "people" ? <Field label={t("emailAddresses")}>{(p) => <Textarea {...p} rows={4} value={form.emails} placeholder={t("onePerLine")} onChange={(e) => setForm({ ...form, emails: e.target.value })} />}</Field> : null}
            {error ? (
              <p role="alert" className="text-sm text-danger-ink">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.kind === "remove" ? t("removeName", { name: confirm.card.name }) : t("takeOverName", { name: String(confirm?.card.name) })}
        description={confirm?.kind === "remove" ? t("removeDescription") : t("takeOverDescription")}
        footer={
          <>
            <Button onClick={() => setConfirm(null)}>{t("cancel")}</Button>
            <Button variant={confirm?.kind === "remove" ? "danger" : "primary"} disabled={pending} onClick={() => confirm && run(() => (confirm.kind === "remove" ? removePushCalendarAction(confirm.card.id) : takeOverPushCalendarAction(confirm.card.id)))}>
              {confirm?.kind === "remove" ? t("remove") : t("takeOver")}
            </Button>
          </>
        }
      />

      {push?.view === "status" ? <PushStatus open onOpenChange={(o) => !o && setPush(null)} source={push.src} /> : null}
      {push?.view === "settings" ? (
        <PushDialog open onOpenChange={(o) => !o && setPush(null)} source={{ ...push.src, pushEnabled: true, pushCalendarId: push.src.pushCalendarId } satisfies PushSourceInfo} isAdmin onChanged={() => void load()} />
      ) : null}
    </section>
  );
}

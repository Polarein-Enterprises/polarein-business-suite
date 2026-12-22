"use client";

/*
 * PBS-7.2.18 recurring rows (TB-19): the repeat icon next to a row's title (row page and row peek) and its menu.
 * The icon shows only on rows that repeat (its tooltip gives the rule and the next date), or, for people who can
 * edit the table, faintly as "Repeat…". The menu reads like Notion's: Every N days / weeks (on weekdays) / months
 * (on day N or the "2nd Tuesday") / quarters / years, a start, an optional end date or count, the due-date column,
 * what each copy is made from, and how many days ahead. Writes go through src/server/recurrence-actions.ts.
 */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { getRepeat, setRepeat, skipNextRepeat, stopRepeat, type RepeatState } from "@/server/recurrence-actions";
import { describeRule, FREQS, nthOf, weekdayOf, type Freq, type Monthly, type ScheduleInput } from "@/lib/recurrence";
import { Button, IconButton } from "@/components/ui/Button";
import { DateField } from "@/components/ui/DatePicker";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { IconRefresh } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";

const WD = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const NTH = [[1, "first"], [2, "second"], [3, "third"], [4, "fourth"], [-1, "last"]] as const;

const numClass = cx(fieldClass, "num h-8 w-16 border-line-input px-2 text-base");
const label = "text-sm text-ink-3";
const today = (timeZone = "Asia/Kolkata") => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

type Ends = "never" | "on" | "after";

function initial(s: RepeatState, zone?: string): ScheduleInput & { leadDays: number } {
  if (s.schedule) return { ...s.schedule };
  return { rule: { freq: "week", interval: 1 }, start: s.rowDate ?? today(zone), datePropId: s.dateProps[0]?.id ?? null, templateId: null, leadDays: 0 };
}

export function RepeatMenu({ rowId }: { rowId: string }) {
  const [state, setState] = useState<RepeatState | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<(ScheduleInput & { leadDays: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const tr = useTranslations("database.repeat");
  const userLocale = useUserLocale();
  const formatDay = (day: string) => formatDate(day, userLocale, { locale: "en-GB", timeZone: "UTC" });

  useEffect(() => {
    let live = true;
    getRepeat(rowId).then((s) => live && setState(s), () => undefined);
    return () => void (live = false);
  }, [rowId]);

  if (!state || (!state.schedule && !state.canEdit)) return null;
  const repeating = Boolean(state.schedule);
  const tip = state.pausedReason
    ? state.pausedReason
    : repeating
      ? tr("tip", { summary: String(state.summary), next: state.next ? tr("next", { date: formatDay(state.next) }) : tr("noMore") })
      : tr("repeatEllipsis");

  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, close = false) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error ?? tr("error"));
      setError(null);
      setState(await getRepeat(rowId));
      if (close) setOpen(false);
    });

  const d = draft;
  const set = (patch: Partial<NonNullable<typeof d>>) => d && setDraft({ ...d, ...patch });
  const rule = d?.rule;
  const setRule = (patch: Partial<NonNullable<typeof rule>>) => d && rule && setDraft({ ...d, rule: { ...rule, ...patch } });
  const ends: Ends = d?.end ? "on" : d?.count ? "after" : "never";
  const monthly: Monthly | undefined = rule?.monthly ?? (d ? { by: "day", day: Number(d.start.slice(8, 10)) } : undefined);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) setDraft(initial(state, userLocale.firmTimeZone));
        setError(null);
        setOpen(o);
      }}
      align="start"
      className="flex w-96 flex-col gap-3"
      trigger={
        <IconButton
          size="sm"
          label={tip}
          icon={<IconRefresh size={16} />}
          className={cx("shrink-0", state.pausedReason ? "text-danger-ink!" : repeating ? "text-ink-2" : "text-ink-3 opacity-40 hover:opacity-100 focus-visible:opacity-100")}
        />
      }
    >
      {d && rule ? (
        <fieldset disabled={!state.canEdit || pending} className="flex flex-col gap-3">
          <p className="text-md font-semibold text-ink">{tr("repeat")}</p>
          {state.pausedReason ? <p className="text-sm text-danger-ink">{state.pausedReason}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <span className={label}>{tr("every")}</span>
            <input aria-label={tr("interval")} type="number" min={1} max={366} value={rule.interval} onChange={(e) => setRule({ interval: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} className={numClass} />
            <select aria-label={tr("frequency")} value={rule.freq} onChange={(e) => setRule({ freq: e.target.value as Freq, weekdays: undefined, monthly: undefined })} className={cx(selectClass, "w-auto")}>
              {FREQS.map((f) => (
                <option key={f} value={f}>
                  {tr(`unit.${f}`, { count: rule.interval })}
                </option>
              ))}
            </select>
          </div>
          {rule.freq === "week" ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label={tr("onWeekdays")}>
              {WD.map((w, i) => {
                const days = rule.weekdays?.length ? rule.weekdays : [weekdayOf(d.start)];
                const on = days.includes(i);
                return (
                  <button
                    key={w}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setRule({ weekdays: on ? days.filter((x) => x !== i) : [...days, i].sort() })}
                    className={cx("h-7 rounded-sm px-2 text-sm font-medium transition-colors", on ? "bg-accent-soft text-accent-text" : "text-ink-3 hover:bg-hover hover:text-ink")}
                  >
                    {tr(`short.${w}`)}
                  </button>
                );
              })}
            </div>
          ) : null}
          {(rule.freq === "month" || rule.freq === "quarter") && monthly ? (
            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2">
                <input type="radio" name="monthly" checked={monthly.by === "day"} onChange={() => setRule({ monthly: { by: "day", day: Number(d.start.slice(8, 10)) } })} />
                <span className={label}>{tr("onDay")}</span>
                <input
                  aria-label={tr("dayOfMonth")}
                  type="number"
                  min={1}
                  max={31}
                  disabled={monthly.by !== "day"}
                  value={monthly.by === "day" ? monthly.day : Number(d.start.slice(8, 10))}
                  onChange={(e) => setRule({ monthly: { by: "day", day: Math.min(31, Math.max(1, Math.floor(Number(e.target.value) || 1))) } })}
                  className={numClass}
                />
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="monthly" checked={monthly.by === "nth"} onChange={() => setRule({ monthly: { by: "nth", ...nthOf(d.start) } })} />
                <span className={label}>{tr("onThe")}</span>
                <select aria-label={tr("whichWeek")} disabled={monthly.by !== "nth"} value={monthly.by === "nth" ? monthly.nth : nthOf(d.start).nth} onChange={(e) => monthly.by === "nth" && setRule({ monthly: { ...monthly, nth: Number(e.target.value) as 1 } })} className={cx(selectClass, "w-auto")}>
                  {NTH.map(([n, key]) => (
                    <option key={n} value={n}>
                      {tr(`nth.${key}`)}
                    </option>
                  ))}
                </select>
                <select aria-label={tr("weekday")} disabled={monthly.by !== "nth"} value={monthly.by === "nth" ? monthly.weekday : nthOf(d.start).weekday} onChange={(e) => monthly.by === "nth" && setRule({ monthly: { ...monthly, weekday: Number(e.target.value) } })} className={cx(selectClass, "w-auto")}>
                  {WD.map((w, i) => (
                    <option key={w} value={i}>
                      {tr(`long.${w}`)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          <div className="grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-2">
            <span className={label}>{tr("starts")}</span>
            <DateField label={tr("startDate")} value={d.start} onChange={(v) => v && set({ start: v.slice(0, 10) })} className={cx(selectClass, "w-full text-left")}>
              {formatDay(d.start)}
            </DateField>
            <span className={label}>{tr("ends")}</span>
            <div className="flex items-center gap-2">
              <select aria-label={tr("ends")} value={ends} onChange={(e) => set(e.target.value === "on" ? { end: d.start, count: null } : e.target.value === "after" ? { end: null, count: 10 } : { end: null, count: null })} className={cx(selectClass, "w-auto")}>
                <option value="never">{tr("never")}</option>
                <option value="on">{tr("onDate")}</option>
                <option value="after">{tr("after")}</option>
              </select>
              {ends === "on" ? (
                <DateField label={tr("endDate")} value={d.end ?? null} onChange={(v) => set({ end: v ? v.slice(0, 10) : null })} className={cx(selectClass, "w-auto text-left")}>
                  {formatDay(d.end!)}
                </DateField>
              ) : null}
              {ends === "after" ? (
                <>
                  <input aria-label={tr("copies")} type="number" min={1} max={1000} value={d.count ?? 1} onChange={(e) => set({ count: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} className={numClass} />
                  <span className={label}>{tr("times")}</span>
                </>
              ) : null}
            </div>
            <span className={label}>{tr("dueDate")}</span>
            <select aria-label={tr("dueDateColumn")} value={d.datePropId ?? ""} onChange={(e) => set({ datePropId: e.target.value || null })} className={selectClass}>
              <option value="">{tr("none")}</option>
              {state.dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className={label}>{tr("copyFrom")}</span>
            <select aria-label={tr("copyFrom")} value={d.templateId ?? ""} onChange={(e) => set({ templateId: e.target.value || null })} className={selectClass}>
              <option value="">{tr("thisRow")}</option>
              {state.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {tr("template", { name: t.name })}
                </option>
              ))}
            </select>
            <span className={label}>{tr("create")}</span>
            <div className="flex items-center gap-2">
              <input aria-label={tr("daysBefore")} type="number" min={0} max={365} value={d.leadDays} onChange={(e) => set({ leadDays: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} className={numClass} />
              <span className={label}>{tr("daysBeforeDue")}</span>
            </div>
          </div>
          <p className="text-sm text-ink-2">
            {state.next ? tr("summaryNext", { summary: describeRule(rule, d.start), date: formatDay(state.next) }) : describeRule(rule, d.start)}
          </p>
          <p className="text-xs text-ink-3">{tr("keeps")}</p>
          {error ? <p className="text-sm text-danger-ink">{error}</p> : null}
          {state.canEdit ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => act(() => setRepeat(rowId, d), true)}>
                {repeating ? tr("save") : tr("start")}
              </Button>
              {repeating && state.next ? (
                <Button variant="secondary" size="sm" onClick={() => act(() => skipNextRepeat(rowId))}>
                  {tr("skip")}
                </Button>
              ) : null}
              {repeating ? (
                <Button variant="ghost" size="sm" className="ml-auto" onClick={() => act(() => stopRepeat(rowId), true)}>
                  {tr("stop")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </fieldset>
      ) : null}
    </Popover>
  );
}

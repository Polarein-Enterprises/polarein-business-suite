"use client";

/*
 * 7.4 Push to Google calendar (PBS-7.4.5, mockup 07-push-dialog.png): Source (read-only), Shared calendar (only the ones an Admin
 * made), Title in Google, a preview with the row count and five sample titles, the PRD warning only when it applies. Opened from a
 * source's ••• menu (SourceList). When the source already pushes, the same dialog saves the title style or stops pushing.
 * Server: src/server/calendar-push-actions.ts.
 */
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { selectClass } from "@/components/ui/Input";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Skeleton } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconWarning } from "@/components/ui/icons";
import { COLOR_VAR } from "@/lib/props/registry";
import type { OptionColor } from "@/lib/props/types";
import { getPushPreviewAction, listPushChoicesAction, setSourcePushAction } from "@/server/calendar-push-actions";

type Mode = "row_title" | "table_and_row" | "busy_only";
export type PushSourceInfo = { id: string; name: string; colour: string; pushEnabled?: boolean; pushCalendarId?: string | null; pushTitleMode?: Mode };
type Choice = { id: string; name: string; status: string };
type Preview = { count: number; samples: { title: string; when: string }[]; warnings: string[] };

const MODES: [Mode, string][] = [["row_title", "Row title"], ["table_and_row", "Table name and row title"], ["busy_only", "Show as Busy only"]];

export function PushDialog({ open, onOpenChange, source, isAdmin, onChanged }: { open: boolean; onOpenChange: (o: boolean) => void; source: PushSourceInfo; isAdmin: boolean; onChanged?: () => void }) {
  const pushing = !!source.pushEnabled;
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [calendar, setCalendar] = useState(source.pushCalendarId ?? "");
  const [mode, setMode] = useState<Mode>(source.pushTitleMode ?? "table_and_row");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [pending, start] = useTransition();
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void listPushChoicesAction().then((r) => {
      if (!live) return;
      if (!r.ok) return setError(r.error);
      const usable = r.data.filter((c) => c.status === "active");
      setChoices(usable);
      setCalendar((cur) => cur || usable[0]?.id || "");
    });
    return () => void (live = false);
  }, [open]);

  useEffect(() => {
    if (!open || !calendar) return;
    const n = ++seq.current;
    setPreview(null);
    void getPushPreviewAction(source.id, { pushCalendarId: calendar, titleMode: mode }).then((r) => {
      if (n !== seq.current) return;
      if (r.ok) setPreview(r.data);
      else setError(r.error);
    });
  }, [open, calendar, mode, source.id]);

  const save = () =>
    start(async () => {
      setError(null);
      const r = await setSourcePushAction(source.id, { pushEnabled: true, pushCalendarId: calendar, pushTitleMode: mode });
      if (!r.ok) return setError(r.error);
      onChanged?.();
      onOpenChange(false);
    });
  const stop = () =>
    start(async () => {
      const r = await setSourcePushAction(source.id, { pushEnabled: false });
      setConfirmStop(false);
      if (!r.ok) return setError(r.error);
      onChanged?.();
      onOpenChange(false);
    });

  const none = choices !== null && choices.length === 0;
  return (
    <>
      <Dialog
        open={open && !confirmStop}
        onOpenChange={onOpenChange}
        title={
          <span className="inline-flex items-center gap-2.5">
            <ServiceLogo id="google_calendar" size={24} decorative />
            Push to Google calendar
          </span>
        }
        footer={
          <>
            {pushing ? (
              <Button variant="danger" className="mr-auto" onClick={() => setConfirmStop(true)} disabled={pending}>
                Stop pushing
              </Button>
            ) : null}
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" onClick={save} disabled={pending || !calendar || none}>
              {pushing ? "Save" : "Start pushing"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-2">Source</span>
            <div className="flex h-8 items-center gap-2 rounded-md border border-line-input bg-surface-sunken px-2.5 text-sm text-ink max-[767px]:h-11 max-[767px]:text-base">
              <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: COLOR_VAR[source.colour as OptionColor] ?? COLOR_VAR.blue }} />
              <span className="truncate">{source.name}</span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="push-calendar" className="text-sm font-medium text-ink-2">
              Shared calendar
            </label>
            {choices === null ? (
              <Skeleton className="h-8 w-full" />
            ) : none ? (
              <div className="flex items-center justify-between gap-3 rounded-md bg-surface-sunken px-3 py-2 text-sm text-ink-2">
                Ask an Admin to create a shared calendar
                {isAdmin ? (
                  <Link href="/settings/organisation/calendar" className="shrink-0 font-medium text-accent hover:underline">
                    Create one
                  </Link>
                ) : null}
              </div>
            ) : (
              <div className="relative">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2">
                  <ServiceLogo id="google_calendar" size={16} decorative />
                </span>
                <select id="push-calendar" className={cx(selectClass, "pl-8")} value={calendar} onChange={(e) => setCalendar(e.target.value)} disabled={pushing}>
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink-2">Title in Google</legend>
            {MODES.map(([v, label]) => (
              <label key={v} className="flex min-h-8 cursor-pointer items-center gap-2.5 text-base text-ink min-[768px]:text-sm">
                <input type="radio" name="push-title" className="size-4 accent-(--accent)" checked={mode === v} onChange={() => setMode(v)} />
                {label}
              </label>
            ))}
          </fieldset>

          {calendar ? (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium text-ink-2">{preview ? `Preview · ${preview.count} ${preview.count === 1 ? "row" : "rows"} will be pushed` : "Preview"}</span>
              <ul className="flex flex-col rounded-md border border-line px-3" aria-live="polite">
                {preview === null ? (
                  <li className="py-3">
                    <Skeleton className="h-4 w-2/3" />
                  </li>
                ) : preview.samples.length === 0 ? (
                  <li className="py-2.5 text-sm text-ink-3">No rows with a date yet</li>
                ) : (
                  preview.samples.map((s, i) => (
                    <li key={i} className="flex items-center gap-2.5 border-b border-line-faint py-2 text-sm last:border-0">
                      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: COLOR_VAR[source.colour as OptionColor] ?? COLOR_VAR.blue }} />
                      <span className="min-w-0 flex-1 truncate text-ink">{s.title}</span>
                      <span className="shrink-0 text-ink-3">{s.when}</span>
                    </li>
                  ))
                )}
              </ul>
            </div>
          ) : null}

          {preview?.warnings.map((w) => (
            <p key={w} role="status" className="flex items-start gap-2.5 rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning-ink">
              <IconWarning size={16} className="mt-0.5 shrink-0" />
              {w}
            </p>
          ))}
          {error ? (
            <p role="alert" className="flex items-start gap-2 text-sm text-danger-ink">
              <IconWarning size={15} className="mt-0.5 shrink-0" />
              {error}
            </p>
          ) : null}
        </div>
      </Dialog>

      <Dialog
        open={open && confirmStop}
        onOpenChange={(o) => !o && setConfirmStop(false)}
        title="Stop pushing?"
        description={`Events for ${source.name} are removed from the shared calendar. The table stays on the calendar page.`}
        footer={
          <>
            <Button onClick={() => setConfirmStop(false)}>Cancel</Button>
            <Button variant="danger" onClick={stop} disabled={pending}>
              Stop pushing
            </Button>
          </>
        }
      />
    </>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { IconCheck } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import { getGoogleCalendars, setDefaultEventCalendar, setGoogleCalendarShown } from "@/server/calendar-google-actions";
import type { CalendarListItem } from "@/server/calendar/shown";

/** Side panel list of the person's Google calendars: show, colour, default (PBS-7.4.9). Google content is drawn as text only. */
const COLOURS = ["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple", "orange"] as const;
const cssColour = (c: string) => (c.startsWith("#") ? c : `var(--tag-${c})`);

export function GoogleCalendarList({ onChanged }: { onChanged: () => void }) {
  const [items, setItems] = useState<CalendarListItem[] | null>(null);
  const [error, setError] = useState("");
  const [, start] = useTransition();
  const t = useTranslations("calendar.google");

  const load = useCallback(async () => {
    const r = await getGoogleCalendars();
    if (r.ok) setItems(r.data);
    else {
      setItems([]);
      setError(r.code === "GOOGLE_RECONNECT" ? "" : r.error);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const change = (id: string, patch: { isShown?: boolean; colourOverride?: (typeof COLOURS)[number] | null }) => {
    setError("");
    start(async () => {
      const r = await setGoogleCalendarShown(id, patch);
      if (!r.ok) setError(r.error);
      await load(); // the server decides (limit, push), so redraw from its answer
      if (r.ok) onChanged();
    });
  };
  const makeDefault = (id: string) =>
    start(async () => {
      const r = await setDefaultEventCalendar(id);
      if (!r.ok) setError(r.error);
      await load();
    });

  if (!items?.length) return error ? <p role="alert" className="text-xs text-danger">{error}</p> : null;
  const groups = [
    { title: t("mine"), rows: items.filter((i) => i.group === "mine") },
    { title: t("other"), rows: items.filter((i) => i.group === "other") },
  ].filter((g) => g.rows.length);

  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto" data-testid="google-calendars">
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title} className="flex flex-col gap-0.5">
          <h2 className="px-1 pb-1 text-xs font-medium text-ink-3">{g.title}</h2>
          {g.rows.map((c) => (
            <Row key={c.id} c={c} onToggle={() => change(c.id, { isShown: !c.isShown })} onColour={(v) => change(c.id, { colourOverride: v })} onDefault={() => makeDefault(c.id)} />
          ))}
        </section>
      ))}
      {error ? <p role="alert" className="px-1 text-xs text-danger">{error}</p> : null}
    </div>
  );
}

function Row({ c, onToggle, onColour, onDefault }: { c: CalendarListItem; onToggle: () => void; onColour: (v: (typeof COLOURS)[number] | null) => void; onDefault: () => void }) {
  const t = useTranslations("calendar.google");
  const tColour = useTranslations("calendar.colour");
  const tColourName = useTranslations("calendar.colourName");
  const colour = cssColour(c.colour);
  if (c.isPush) {
    return (
      <div className="flex items-center gap-2 rounded-sm px-1 py-1 text-sm text-ink-4">
        <span aria-hidden className="size-4 shrink-0 rounded-xs border border-line" />
        <span className="min-w-0 flex-1 truncate">{c.name}</span>
        <span className="shrink-0 text-xs">{t("throughTables")}</span>
      </div>
    );
  }
  return (
    <div className="group flex items-center gap-2 rounded-sm px-1 py-1 hover:bg-hover">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={c.isShown} onChange={onToggle} className="peer sr-only" />
        <span aria-hidden className={cx("grid size-4 shrink-0 place-items-center rounded-xs border text-white peer-focus-visible:ring-2 peer-focus-visible:ring-accent")} style={{ borderColor: colour, background: c.isShown ? colour : "transparent" }}>
          {c.isShown ? <IconCheck size={12} /> : null}
        </span>
        <span className="min-w-0 flex-1 truncate">{c.name}</span>
        {c.isDefault ? <span className="shrink-0 text-xs text-ink-4">{t("default")}</span> : null}
      </label>
      <Popover
        align="end"
        className="w-56"
        trigger={
          <button type="button" aria-label={t("options", { name: c.name })} className="grid size-6 shrink-0 place-items-center rounded-sm hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent">
            <span aria-hidden className="size-3 rounded-full" style={{ background: colour }} />
          </button>
        }
      >
        <div role="group" aria-label={t("colour")} className="grid grid-cols-5 gap-2">
          {COLOURS.map((n) => (
            <Tooltip key={n} content={tColourName(n)}>
              <button type="button" aria-label={tColour(n)} aria-pressed={c.colourOverride === n} onClick={() => onColour(n)} className="grid size-8 place-items-center rounded-full text-white focus-visible:ring-2 focus-visible:ring-accent" style={{ background: `var(--tag-${n})` }}>
                {c.colourOverride === n ? <IconCheck size={14} /> : null}
              </button>
            </Tooltip>
          ))}
        </div>
        <div className="mt-3 flex flex-col gap-1">
          <Button size="sm" variant="ghost" disabled={c.colourOverride === null} onClick={() => onColour(null)}>Google&apos;s colour</Button>
          {c.writable ? (
            <Button size="sm" variant="ghost" disabled={c.isDefault} onClick={onDefault}>{c.isDefault ? t("isDefault") : t("useForNew")}</Button>
          ) : null}
        </div>
      </Popover>
    </div>
  );
}

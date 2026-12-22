"use client";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconButton, Button } from "@/components/ui/Button";
import { IconClose, IconLock } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import { COLOR_VAR } from "@/lib/props/registry";
import { listUndatedRows } from "@/server/calendar-row-actions";
import { listCalendarSources, setSourceHidden } from "@/server/calendar-source-actions";
import type { SourceListItem } from "@/server/calendar/sources";
import type { UndatedPage } from "@/server/calendar/rows";

type Colour = keyof typeof COLOR_VAR;
type Group = { rows: UndatedPage["rows"]; next: number | null; canTime: boolean; loading: boolean };
const EMPTY: Group = { rows: [], next: null, canTime: false, loading: true };

/**
 * CA-12 side list: rows with no date, grouped by source, 50 at a time, title filter. A row is dragged onto the grid (data-* on the row tell
 * the grid's drop what it is); a locked row is grey and can't be dragged. The checkboxes are the page's "show on my calendar" setting.
 * `version` changes after a drop so the list reloads. `onOpen` is the row drawer (tap on a phone, where nothing is dragged).
 */
export function UndatedPanel({ version, phone, onClose, onOpen, onVisibility }: { version: number; phone: boolean; onClose: () => void; onOpen: (s: { sourceId: string; tableId: string; rowId: string }) => void; onVisibility: () => void }) {
  const t = useTranslations("calendar.undated");
  const [sources, setSources] = useState<SourceListItem[] | null>(null);
  const [groups, setGroups] = useState<Record<string, Group>>({});
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const loadSources = useCallback(async () => {
    const r = await listCalendarSources();
    if (r.ok) setSources(r.data.filter((s) => s.state === "ok"));
    else setError(r.error);
  }, []);
  useEffect(() => void loadSources(), [loadSources]);

  const key = sources?.map((s) => `${s.id}${s.hidden ? "-" : "+"}`).join();
  // (Re)load the first page of every ticked source when the filter, the ticks or a drop change. The filter waits 250 ms for typing.
  useEffect(() => {
    if (!sources) return;
    const mine = ++seq.current;
    const t = setTimeout(async () => {
      const live = sources.filter((s) => !s.hidden);
      setGroups((g) => Object.fromEntries(live.map((s) => [s.id, { ...(g[s.id] ?? EMPTY), loading: true }])));
      const all = await Promise.all(live.map((s) => listUndatedRows({ sourceId: s.id, query })));
      if (mine !== seq.current) return;
      const next: Record<string, Group> = {};
      live.forEach((s, i) => {
        const r = all[i];
        next[s.id] = r.ok ? { ...r.data, loading: false } : { ...EMPTY, loading: false };
        if (!r.ok) setError(r.error);
      });
      setGroups(next);
    }, query ? 250 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the ticked sources
  }, [key, query, version]);

  // Rows are dragged with FullCalendar's own external Draggable (so the grid's drop sees them).
  useEffect(() => {
    const el = listRef.current;
    if (!el || phone) return;
    let d: { destroy(): void } | undefined;
    let dead = false;
    void import("@fullcalendar/react/interaction").then(({ Draggable }) => {
      if (!dead) d = new Draggable(el, { itemSelector: "[data-undated='1']", eventData: () => ({ create: false }) });
    });
    return () => {
      dead = true;
      d?.destroy();
    };
  }, [phone, sources]);

  const more = async (s: SourceListItem) => {
    const g = groups[s.id];
    if (!g || g.next === null) return;
    setGroups((x) => ({ ...x, [s.id]: { ...g, loading: true } }));
    const r = await listUndatedRows({ sourceId: s.id, offset: g.next, query });
    setGroups((x) => ({ ...x, [s.id]: r.ok ? { rows: [...g.rows, ...r.data.rows], next: r.data.next, canTime: r.data.canTime, loading: false } : { ...g, loading: false } }));
    if (!r.ok) setError(r.error);
  };
  const tick = async (s: SourceListItem) => {
    setSources((l) => l?.map((x) => (x.id === s.id ? { ...x, hidden: !x.hidden } : x)) ?? l);
    const r = await setSourceHidden(s.id, !s.hidden);
    if (!r.ok) setError(r.error);
    onVisibility();
  };

  return (
    <section aria-label={t("label")} onKeyDown={(e) => e.key === "Escape" && onClose()} className={cx("flex min-h-0 flex-col gap-3 bg-canvas", phone ? "fixed inset-x-0 top-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 p-4" : "w-[280px] shrink-0")}>
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-md font-semibold">{t("title")}</h2>
        <IconButton label={t("close")} icon={<IconClose size={16} />} onClick={onClose} className={phone ? "size-11" : undefined} />
      </div>
      <Input type="search" aria-label={t("filterLabel")} placeholder={t("filter")} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={!phone} />
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        {sources?.map((s) => {
          const g = groups[s.id];
          return (
            <div key={s.id} className="flex flex-col gap-1">
              <label className="flex min-h-8 items-center gap-2 px-1 text-xs font-medium text-ink-3">
                <input type="checkbox" checked={!s.hidden} onChange={() => void tick(s)} aria-label={t("show", { name: s.name })} style={{ accentColor: COLOR_VAR[s.colour as Colour] }} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
              </label>
              {!s.hidden && g ? (
                <>
                  <ul className="flex flex-col">
                    {g.rows.map((r) => {
                      const body = (
                        <>
                          <span className="min-w-0 flex-1 truncate">{r.title || t("untitled")}</span>
                          {r.canEdit ? null : <IconLock size={14} className="shrink-0" />}
                        </>
                      );
                      const cls = cx("flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm max-md:min-h-11", r.canEdit ? "cursor-grab text-ink hover:bg-hover" : "text-ink-3");
                      return (
                        <li key={r.rowId}>
                          {r.canEdit && !phone ? (
                            <div data-undated="1" data-source={s.id} data-row={r.rowId} data-title={r.title} data-time={g.canTime ? "1" : "0"} className={cls}>{body}</div>
                          ) : (
                            <Tooltip content={r.canEdit ? t("open") : t("viewOnly")}>
                              <button type="button" onClick={() => onOpen({ sourceId: s.id, tableId: s.tableId, rowId: r.rowId })} className={cx(cls, "cursor-pointer")}>{body}</button>
                            </Tooltip>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {g.loading && !g.rows.length ? <p role="status" className="px-2 text-sm text-ink-3">{t("loading")}</p> : null}
                  {!g.loading && !g.rows.length ? <p className="px-2 text-sm text-ink-3">{query ? t("noMatches") : t("empty")}</p> : null}
                  {g.next !== null ? <Button size="sm" variant="ghost" disabled={g.loading} onClick={() => void more(s)}>{t("more")}</Button> : null}
                </>
              ) : null}
            </div>
          );
        })}
        {sources && !sources.length ? <p className="px-2 text-sm text-ink-3">{t("noTables")}</p> : null}
      </div>
    </section>
  );
}

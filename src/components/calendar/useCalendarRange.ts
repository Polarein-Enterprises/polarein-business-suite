"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Range } from "@/lib/calendar/contracts";
import { getCalendarRangeAction } from "@/server/calendar-actions";
import type { CalendarRange } from "@/server/calendar/range";

const REFETCH_MS = 30_000;
const key = (r: Range) => `${r.from}|${r.to}`;

/**
 * The page's data for the visible range. Ranges are kept in memory, so going back to one shows it at once; the data is
 *  fetched again, silently, every 30 s while the tab is visible (from the server's cache, which Google's webhooks keep
 * current) and when the tab is looked at again (then `sync` re-reads Google first, at most once per 30 s).
 * While a new range loads the last data stays on screen, so the grid never blanks between weeks.
 */
export function useCalendarRange(range: Range | null, sync?: () => Promise<unknown>) {
  const cache = useRef(new Map<string, CalendarRange>());
  const [data, setData] = useState<CalendarRange | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Range | null>(null);
  current.current = range;

  const syncRef = useRef(sync);
  syncRef.current = sync;
  const synced = useRef(Date.now());

  const load = useCallback(async (r: Range, silent = false) => {
    if (!silent) setLoading(true);
    const res = await getCalendarRangeAction(r);
    if (key(current.current ?? { from: "", to: "" }) !== key(r)) return; // the person moved on
    setLoading(false);
    if (res.ok) {
      cache.current.set(key(r), res.data);
      setData(res.data);
      setError(null);
    } else setError(res.error);
  }, []);

  const rangeKey = range ? key(range) : null;
  useEffect(() => {
    if (!range) return;
    const hit = cache.current.get(key(range));
    if (hit) setData(hit);
    void load(range, Boolean(hit));
    const again = () => document.visibilityState === "visible" && current.current && void load(current.current, true);
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      if (syncRef.current && Date.now() - synced.current > REFETCH_MS) {
        synced.current = Date.now();
        await syncRef.current().catch(() => undefined);
      }
      again();
    };
    // Live without a button: every 30 s while visible (and on each look) Google is synced incrementally, then the range re-read.
    // With CALENDAR_WEBHOOK_URL set, Google's push keeps the cache fresh between ticks.
    const timer = setInterval(() => void onVisible(), REFETCH_MS);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the range object changes each render; its key is what matters
  }, [rangeKey, load]);

  const refetch = useCallback(async () => {
    cache.current.clear();
    if (current.current) await load(current.current, true);
  }, [load]);
  return { data, loading, error, refetch, cached: rangeKey ? cache.current.has(rangeKey) : false };
}

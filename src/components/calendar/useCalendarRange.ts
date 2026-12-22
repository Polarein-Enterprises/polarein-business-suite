"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Range } from "@/lib/calendar/contracts";
import { getCalendarRangeAction } from "@/server/calendar-actions";
import type { CalendarRange } from "@/server/calendar/range";

const REFETCH_MS = 60_000;
const key = (r: Range) => `${r.from}|${r.to}`;

/**
 * The page's data for the visible range. Ranges are kept in memory, so going back to one shows it at once; the data is
 * fetched again when the window gets focus and every 60 s (from the local cache only, never Google: that is Refresh).
 * While a new range loads the last data stays on screen, so the grid never blanks between weeks.
 */
export function useCalendarRange(range: Range | null) {
  const cache = useRef(new Map<string, CalendarRange>());
  const [data, setData] = useState<CalendarRange | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Range | null>(null);
  current.current = range;

  const load = useCallback(async (r: Range) => {
    setLoading(true);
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
    void load(range);
    const again = () => current.current && void load(current.current);
    const timer = setInterval(again, REFETCH_MS);
    const onVisible = () => document.visibilityState === "visible" && again();
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the range object changes each render; its key is what matters
  }, [rangeKey, load]);

  const refetch = useCallback(async () => {
    cache.current.clear();
    if (current.current) await load(current.current);
  }, [load]);
  return { data, loading, error, refetch, cached: rangeKey ? cache.current.has(rangeKey) : false };
}

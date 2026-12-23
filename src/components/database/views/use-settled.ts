"use client";

import { useEffect, useState } from "react";

/**
 * A chart or number setting changes at once; its rows come from the server a moment later. Until new data arrives, `applying`
 * is true and `shown` is what was last drawn, so the old picture stays (dimmed) instead of the new setting on old rows.
 * `sig` holds only the settings the server has to run again for. A request that never answers gives up after 20 seconds.
 */
export function useSettled<T>(sig: string, data: unknown, value: T): { shown: T; applying: boolean } {
  const [held, setHeld] = useState({ sig, data, value });
  const applying = sig !== held.sig && data === held.data;
  if (!applying && (held.sig !== sig || held.data !== data)) setHeld({ sig, data, value });
  useEffect(() => {
    if (!applying) return;
    const t = setTimeout(() => setHeld({ sig, data, value }), 20_000);
    return () => clearTimeout(t);
  }, [applying, sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return { shown: applying ? held.value : value, applying };
}

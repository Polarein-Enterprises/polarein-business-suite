"use client";

/* Data for page components: one cached request per table, reloads on focus and after any component write. */
import { useEffect, useState } from "react";
import { loadTable } from "@/server/component-actions";


type Res<T> = { ok: true; data: T } | { ok: false; error: string };
export type TableData = Extract<Awaited<ReturnType<typeof loadTable>>, { ok: true }>["data"];

/** Fired after a component writes to a table, so every component showing it reloads. */
export const CHANGED_EVENT = "pbs:component-changed";
const tableCache = new Map<string, { at: number; p: Promise<Res<TableData>> }>();

/** One request per table for every component that mounts or reloads within 2 s (a dashboard reads one table many times). */
export function fetchTable(id: string): Promise<Res<TableData>> {
  const hit = tableCache.get(id);
  if (hit && Date.now() - hit.at < 2000) return hit.p;
  const p = loadTable(id).catch((): Res<TableData> => ({ ok: false, error: "Couldn't load this table." }));
  tableCache.set(id, { at: Date.now(), p });
  return p;
}
export function tableChanged(id: string) {
  tableCache.delete(id);
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: id }));
}

/** Loads `key`'s data, keeps the last result while reloading, and reloads on focus and after any component write. */
export function useLoad<T>(key: string | null, load: () => Promise<Res<T>>) {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: string }>({ key: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!key) return;
    let live = true;
    load().then(
      (r) => live && setState(r.ok ? { key, data: r.data } : { key, error: r.error }),
      () => live && setState({ key, error: "Couldn't load this. Reload the page." }),
    );
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    window.addEventListener("focus", again);
    window.addEventListener(CHANGED_EVENT, again);
    return () => {
      window.removeEventListener("focus", again);
      window.removeEventListener(CHANGED_EVENT, again);
    };
  }, []);
  const fresh = state.key === key;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, loading: Boolean(key) && !fresh };
}


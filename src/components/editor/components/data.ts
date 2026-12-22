"use client";

/* Data for page components: one cached request per table, reloads on focus and after any component write. */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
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

/* 7.2.15 (TB-15): one EventSource per table per tab (src/app/api/databases/[id]/stream), shared by every mounted view. */
type Live = { subs: Set<() => void>; es?: EventSource; timer?: number; retry?: number; wait: number; dropped: boolean };
const live = new Map<string, Live>();
function connect(id: string, l: Live) {
  const es = (l.es = new EventSource(`/api/databases/${id}/stream`));
  // Writes land in bursts (a cell plus the rollups it reaches): one re-run per 300 ms.
  const ping = () => {
    clearTimeout(l.timer);
    l.timer = window.setTimeout(() => (tableChanged(id), l.subs.forEach((f) => f())), 300);
  };
  es.onmessage = ping;
  es.onopen = () => {
    l.wait = 1000;
    if (l.dropped) ping(); // pings may have been missed while away
    l.dropped = false;
  };
  es.onerror = () => {
    es.close(); // reconnect here, with backoff, rather than the browser's fixed retry
    if (live.get(id) !== l) return;
    l.dropped = true;
    l.retry = window.setTimeout(() => connect(id, l), l.wait);
    l.wait = Math.min(l.wait * 2, 30_000);
  };
}
/**
 * Keeps a mounted view live: when the table changes on any screen, fires tableChanged (components and embedded
 * views reload) and `onPing` (a server-rendered view refreshes). ponytail: this tab's own writes also ping back
 * once (one extra re-run); tag pings with a tab id if that shows up as load.
 */
export function useTableStream(id: string | null | undefined, onPing?: () => void) {
  const cb = useRef(onPing);
  useEffect(() => void (cb.current = onPing));
  useEffect(() => {
    if (!id) return;
    let l = live.get(id);
    if (!l) live.set(id, (l = { subs: new Set(), wait: 1000, dropped: false }));
    const f = () => cb.current?.();
    l.subs.add(f);
    if (!l.es) connect(id, l);
    return () => {
      l.subs.delete(f);
      if (l.subs.size) return;
      live.delete(id);
      l.es?.close();
      clearTimeout(l.timer);
      clearTimeout(l.retry);
    };
  }, [id]);
}

/** Loads `key`'s data, keeps the last result while reloading, and reloads on focus and after any component write. */
export function useLoad<T>(key: string | null, load: () => Promise<Res<T>>) {
  const t = useTranslations("editor.data");
  const [state, setState] = useState<{ key: string | null; data?: T; error?: string; failed?: boolean }>({ key: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!key) return;
    let live = true;
    load().then(
      (r) => live && setState(r.ok ? { key, data: r.data } : { key, error: r.error }),
      () => live && setState({ key, failed: true }),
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
  return { data: fresh ? state.data : undefined, error: fresh ? (state.failed ? t("loadFailed") : state.error) : undefined, loading: Boolean(key) && !fresh };
}


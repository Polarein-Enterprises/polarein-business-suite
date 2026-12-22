"use client";

/*
 * On a phone (under 640px) a table view opens as a list of rows (TB-3 logic 8; owner, 18 Dec), with the grid as
 * an option. The choice is this device's, per view.
 */
import { useCallback, useSyncExternalStore } from "react";

const QUERY = "(max-width: 639px)";
const EVENT = "pbs:phone-grid";
const key = (viewId: string) => `pbs:phone-grid:${viewId}`;

const subscribe = (on: () => void) => {
  const q = window.matchMedia(QUERY);
  q.addEventListener("change", on);
  window.addEventListener(EVENT, on);
  return () => (q.removeEventListener("change", on), window.removeEventListener(EVENT, on));
};

export function usePhoneList(viewId: string) {
  const state = useSyncExternalStore(
    subscribe,
    () => (window.matchMedia(QUERY).matches ? (localStorage.getItem(key(viewId)) ? "grid" : "list") : "wide"),
    () => "wide" as const,
  );
  const setGrid = useCallback(
    (on: boolean) => {
      if (on) localStorage.setItem(key(viewId), "1");
      else localStorage.removeItem(key(viewId));
      window.dispatchEvent(new Event(EVENT));
    },
    [viewId],
  );
  return { phone: state !== "wide", list: state === "list", setGrid };
}

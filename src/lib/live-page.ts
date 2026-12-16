"use client";

/*
 * 7.4 live editing: the open page's collab provider (registered by the Editor) lets the rest of the page chrome
 * share it: the title travels in the doc's "pbs" map (so a rename shows in other windows at once), and the
 * awareness list gives the avatars of who else is on the page.
 */
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { useEffect, useState } from "react";

const providers = new Map<string, HocuspocusProvider>();
const subs = new Set<() => void>();

export function registerLivePage(pageId: string, provider: HocuspocusProvider) {
  providers.set(pageId, provider);
  subs.forEach((f) => f());
  return () => {
    if (providers.get(pageId) === provider) providers.delete(pageId);
    subs.forEach((f) => f());
  };
}

function useProviderFor(pageId: string) {
  const [p, setP] = useState(() => providers.get(pageId) ?? null);
  useEffect(() => {
    const f = () => setP(providers.get(pageId) ?? null);
    subs.add(f);
    f();
    return () => void subs.delete(f);
  }, [pageId]);
  return p;
}

/** Tell other windows the title changed. */
export function shareTitle(pageId: string, title: string) {
  providers.get(pageId)?.document.getMap("pbs").set("title", title);
  // Same window: the sidebar renames a page that is open here (the doc's own change only reaches other windows).
  window.dispatchEvent(new CustomEvent("pbs:title", { detail: { pageId, title } }));
}

/** Calls `onTitle` when someone else renames this page (after the first sync, so a stale copy never wins). */
export function useLiveTitle(pageId: string, onTitle: (t: string) => void) {
  const provider = useProviderFor(pageId);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ pageId: string; title: string }>).detail;
      if (d.pageId === pageId) onTitle(d.title);
    };
    window.addEventListener("pbs:title", on);
    return () => window.removeEventListener("pbs:title", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);
  useEffect(() => {
    if (!provider) return;
    const map = provider.document.getMap("pbs");
    const on = (_: unknown, tr: { origin: unknown }) => {
      const t = map.get("title");
      if (tr.origin === provider && typeof t === "string") onTitle(t);
    };
    let off = () => {};
    const start = () => {
      off();
      map.observe(on as never);
      off = () => map.unobserve(on as never);
    };
    if (provider.isSynced) start();
    provider.on("synced", start);
    return () => (provider.off("synced", start), off());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
}

export type Peer = { name: string; color: string };

/** Everyone else on this page right now (one per name), from the provider's awareness. */
export function usePeers(pageId: string): Peer[] {
  const provider = useProviderFor(pageId);
  const [peers, setPeers] = useState<Peer[]>([]);
  useEffect(() => {
    const aw = provider?.awareness;
    if (!aw) return setPeers([]);
    const read = () => {
      const seen = new Map<string, Peer>();
      aw.getStates().forEach((s, id) => {
        const u = (s as { user?: { name?: unknown; color?: unknown } }).user;
        if (id !== aw.clientID && typeof u?.name === "string" && !seen.has(u.name)) seen.set(u.name, { name: u.name, color: typeof u.color === "string" ? u.color : "#888" });
      });
      setPeers([...seen.values()]);
    };
    read();
    aw.on("change", read);
    return () => aw.off("change", read);
  }, [provider]);
  return peers;
}

"use client";

/*
 * What a chip that names a page may show. The title stored in the chip is never used: the sidebar's directory answers for
 * the pages it holds, and the server (getPageTitles) for the rest, rows and meetings included.
 * undefined = still asking, null = closed to me.
 */
import { useContext, useEffect, useState } from "react";
import { getPageTitles } from "@/server/editor-actions";
import { DirectoryContext } from "./directory";

export type LivePage = { title: string; iconEmoji: string | null } | null | undefined;

// Answers live as long as the directory they were asked beside, so a reload of it asks again.
const caches = new WeakMap<object, Map<string, Promise<LivePage>>>();
const noDirectory = {};
let queue: { id: string; done: (p: LivePage) => void }[] = [];

function ask(id: string) {
  return new Promise<LivePage>((done) => {
    queue.push({ id, done });
    if (queue.length > 1) return;
    setTimeout(() => {
      const batch = queue.splice(0, 200);
      const rest = queue.splice(0);
      for (const r of rest) void ask(r.id).then(r.done);
      getPageTitles(batch.map((b) => b.id)).then(
        (out) => batch.forEach((b) => b.done(out[b.id] && !("closed" in out[b.id]!) ? (out[b.id] as LivePage) : null)),
        () => batch.forEach((b) => b.done(null)),
      );
    }, 0);
  });
}

export function useLivePage(id: string): LivePage {
  const dir = useContext(DirectoryContext);
  const listed = dir?.pages.find((p) => p.id === id);
  const [answer, setAnswer] = useState<{ id: string; page: LivePage }>();
  useEffect(() => {
    if (!id || listed) return;
    let live = true;
    const key = dir ?? noDirectory;
    const cache = caches.get(key) ?? new Map<string, Promise<LivePage>>();
    caches.set(key, cache);
    let p = cache.get(id);
    if (!p) cache.set(id, (p = ask(id)));
    void p.then((page) => live && setAnswer({ id, page }));
    return () => {
      live = false;
    };
  }, [id, listed, dir]);
  return listed ? { title: listed.title, iconEmoji: listed.iconEmoji } : answer?.id === id ? answer.page : undefined;
}

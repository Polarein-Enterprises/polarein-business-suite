"use client";

/** 7.4 Avatars of the other people on this page right now (their cursors show in the text in the same colour). */
import { usePeers } from "@/lib/live-page";

export function PagePresence({ pageId }: { pageId: string }) {
  const peers = usePeers(pageId);
  if (!peers.length) return null;
  return (
    <div className="flex items-center -space-x-1.5" aria-label="People on this page">
      {peers.slice(0, 5).map((p) => (
        <span key={p.name} title={p.name} className="flex size-6 items-center justify-center rounded-full border border-canvas text-xs font-semibold text-black" style={{ background: p.color }}>
          {p.name.trim().charAt(0).toUpperCase()}
        </span>
      ))}
      {peers.length > 5 ? <span className="pl-2.5 text-xs text-ink-3">+{peers.length - 5}</span> : null}
    </div>
  );
}

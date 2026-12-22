"use client";

/*
 * Linked Drive files as cards (7.5 GW-6, GW-7): one component for a page block and a table cell. A card shows what THIS viewer is
 * allowed to see: details only when Google says they can open the file, otherwise the name and the one thing they can do next
 * (Request access, Connect Google, Allow viewing Drive, Reconnect, Check again). The server decides; this only draws it.
 * `DriveApiContext` lets the sandbox and tests run without Google; it defaults to the real server actions.
 */
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpRight, IconLink } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { PREVIEW_LABEL, type DriveCard } from "@/lib/drive";
import { linkDriveFile, requestAccess, resolveLinks } from "@/server/drive-actions";
import type { DriveResult } from "@/server/google/drive-action";
import type { AccessRequestResult } from "@/server/google/drive-links";

const DrivePicker = lazy(() => import("./DrivePicker").then((m) => ({ default: m.DrivePicker }))); // the picker loads when first opened

export type DriveApi = {
  resolve: (linkIds: string[], fresh?: boolean) => Promise<DriveResult<DriveCard[]>>;
  request: (pageId: string, linkId: string, message: string | null) => Promise<DriveResult<AccessRequestResult>>;
  link: (pageId: string, driveFileId: string) => Promise<DriveResult<{ linkId: string; card: DriveCard }>>;
};
const REAL: DriveApi = {
  resolve: (linkIds, fresh) => resolveLinks({ linkIds, fresh }),
  request: (pageId, linkId, message) => requestAccess({ pageId, linkId, message }),
  link: (pageId, driveFileId) => linkDriveFile({ pageId, driveFileId }),
};
export const DriveApiContext = createContext<DriveApi>(REAL);

/* One store for the page: cards by link id, loaded in batches (a page with 200 links asks for the first 50 at once). ---------- */
type Store = { cards: Map<string, DriveCard>; failed: Set<string>; listeners: Set<() => void>; queue: Set<string>; timer: ReturnType<typeof setTimeout> | null; version: number };
const stores = new WeakMap<DriveApi, Store>();
const storeOf = (api: DriveApi): Store => {
  let s = stores.get(api);
  if (!s) stores.set(api, (s = { cards: new Map(), failed: new Set(), listeners: new Set(), queue: new Set(), timer: null, version: 0 }));
  return s;
};
const emit = (s: Store) => (s.version++, s.listeners.forEach((l) => l()));
function load(api: DriveApi, ids: string[], fresh = false) {
  const s = storeOf(api);
  for (const id of ids) if (fresh || !s.cards.has(id)) s.queue.add(id);
  if (s.timer || !s.queue.size) return;
  s.timer = setTimeout(async () => {
    s.timer = null;
    const batch = [...s.queue].slice(0, 50);
    batch.forEach((id) => s.queue.delete(id));
    const r = await api.resolve(batch, fresh);
    if (r.ok) {
      for (const c of r.data) s.cards.set(c.linkId, c);
      for (const id of batch) if (!r.data.some((c) => c.linkId === id)) s.failed.add(id); // a link this workspace doesn't have
    } else for (const id of batch) s.failed.add(id);
    emit(s);
    if (s.queue.size) load(api, []);
  }, 20);
}
/** The card for a link id, or "loading" until the first answer. */
export function useDriveCard(linkId: string): { card: DriveCard | null; missing: boolean; again: () => void } {
  const api = useContext(DriveApiContext);
  const s = storeOf(api);
  const snap = useSyncExternalStore((l) => (s.listeners.add(l), () => void s.listeners.delete(l)), () => s.version, () => 0);
  void snap;
  useEffect(() => {
    if (linkId) load(api, [linkId]);
  }, [api, linkId]);
  const again = useCallback(() => {
    s.cards.delete(linkId);
    emit(s);
    load(api, [linkId], true);
  }, [api, s, linkId]);
  return { card: s.cards.get(linkId) ?? null, missing: s.failed.has(linkId), again };
}
/** Puts a card the server just returned (after linking) into the store so the block draws at once. */
export function primeDriveCard(api: DriveApi, card: DriveCard) {
  const s = storeOf(api);
  s.cards.set(card.linkId, card);
  emit(s);
}

const bytes = (n: number | null) => (n === null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const here = () => (typeof window === "undefined" ? "/" : window.location.pathname + window.location.search);
const connectHref = (set: "connect" | "drive_view") => `/api/connections/google?${new URLSearchParams({ return: here(), set })}`;
const shell = "flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3";
const act = "max-[767px]:h-11";

export function DriveCardView({ linkId, pageId, className }: { linkId: string; pageId: string | null; className?: string }) {
  const api = useContext(DriveApiContext);
  const { card, missing, again } = useDriveCard(linkId);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ to: string | null; already: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<HTMLParagraphElement>(null);

  if (missing) return <div className={cx(shell, className)}><span className="text-sm text-ink-3">This Drive link isn&rsquo;t available.</span></div>;
  if (!card)
    return (
      <SkeletonGroup className={cx(shell, className)} label="Checking with Google…">
        <Skeleton className="size-6" />
        <Skeleton className="h-3" w="40%" />
      </SkeletonGroup>
    );
  const send = async () => {
    if (!pageId) return;
    setBusy(true);
    setError(null);
    const r = await api.request(pageId, linkId, note.trim() || null);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setSent({ to: r.data.to, already: r.data.already });
    setAsking(false);
    if (r.data.googleUrl) window.open(r.data.googleUrl, "_blank", "noopener,noreferrer"); // Google's own request page, where Google asks the file's owner too
  };
  const Name = ({ muted }: { muted?: boolean }) => (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <ServiceLogo id="google_drive" size={20} decorative className={muted ? "opacity-45 grayscale" : undefined} />
      <span className={cx("min-w-0 truncate text-sm font-medium", muted ? "text-ink-2" : "text-ink")}>{card.name}</span>
    </span>
  );
  const status = (text: string) => <span className="text-sm text-ink-3">{text}</span>;

  if (card.state === "open" && card.open) {
    const o = card.open;
    const meta = [PREVIEW_LABEL[o.previewKind], bytes(o.sizeBytes), o.modifiedAt ? `Edited ${when(o.modifiedAt)}` : ""].filter(Boolean).join(" · ");
    return (
      <div className={cx(shell, className)}>
        <Name />
        <span className="text-xs text-ink-3 max-sm:pl-[30px]">{meta}</span>
        <span className="flex items-center gap-1 max-sm:pl-[30px]">
          {o.openUrl ? (
            <Tooltip content="Open in Google">
              <a href={o.openUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open ${card.name} in Google`} className={cx("btn inline-flex size-8 items-center justify-center rounded-sm text-ink-2 hover:bg-hover hover:text-ink", "max-[767px]:size-11")}>
                <IconArrowUpRight size={16} />
              </a>
            </Tooltip>
          ) : null}
          {o.openUrl ? (
            <Tooltip content="Copy link">
              <button type="button" aria-label="Copy link" className="btn inline-flex size-8 items-center justify-center rounded-sm text-ink-2 hover:bg-hover hover:text-ink max-[767px]:size-11" onClick={() => void navigator.clipboard?.writeText(o.openUrl!.replace(/[?&]authuser=[^&]*/, ""))}>
                <IconLink size={16} />
              </button>
            </Tooltip>
          ) : null}
        </span>
      </div>
    );
  }
  return (
    <div className={cx(shell, "flex-wrap", className)} data-state={card.state}>
      <Name muted />
      {card.state === "external" ? (
        card.openUrl ? (
          <Button size="sm" variant="secondary" className={act} asChild>
            <a href={card.openUrl} target="_blank" rel="noopener noreferrer">
              Open in Google
            </a>
          </Button>
        ) : null
      ) : card.state === "trashed" ? (
        status("This file is in Google\u2019s trash.")
      ) : card.state === "not_connected" ? (
        <Button size="sm" variant="secondary" className={act} onClick={() => (window.location.href = connectHref("connect"))}>
          Connect Google
        </Button>
      ) : card.state === "needs_reconnect" ? (
        <Button size="sm" variant="secondary" className={act} onClick={() => (window.location.href = connectHref("connect"))}>
          Reconnect Google
        </Button>
      ) : card.state === "scope_missing" ? (
        <Button size="sm" variant="secondary" className={act} onClick={() => (window.location.href = connectHref("drive_view"))}>
          Allow viewing Drive
        </Button>
      ) : card.state === "unavailable" ? (
        <>
          {status("Couldn\u2019t check with Google right now.")}
          <Button size="sm" variant="ghost" className={act} onClick={again}>
            Try again
          </Button>
        </>
      ) : (
        /* no_access */ <>
          {sent || card.request ? (
            <p ref={live} role="status" className="text-sm text-ink-2">
              Requested{(sent?.to ?? card.request?.to) ? `. ${sent?.to ?? card.request?.to} was notified.` : "."}
            </p>
          ) : (
            status("You don\u2019t have access, or it was deleted.")
          )}
          {!asking && !(sent || card.request) && pageId ? (
            <Button size="sm" variant="secondary" className={act} onClick={() => setAsking(true)}>
              Request access
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" className={act} onClick={again}>
            Check again
          </Button>
        </>
      )}
      {asking ? (
        <form className="flex w-full items-center gap-2" onSubmit={(e) => (e.preventDefault(), void send())}>
          <Input aria-label="Note for the person who can share it" autoFocus maxLength={300} placeholder="Add a note (optional)" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAsking(false))} />
          <Button type="submit" variant="primary" size="sm" className={act} loading={busy}>
            Send
          </Button>
          <Button type="button" variant="ghost" size="sm" className={act} onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="w-full text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The picker plus the link step, for the Files cell and the Drive block: pick a file, link it to `pageId`, hand back the card. Errors show inside the picker's host as an alert. */
export function DriveAddPicker({ pageId, open, onOpenChange, onLinked }: { pageId: string; open: boolean; onOpenChange: (o: boolean) => void; onLinked: (link: { linkId: string; card: DriveCard }) => void }) {
  const api = useContext(DriveApiContext);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Suspense fallback={null}>
      <DrivePicker
        open={open}
        onOpenChange={onOpenChange}
        mode="file"
        title="Add from Drive"
        onPick={async (p) => {
          setError(null);
          const r = await api.link(pageId, p.id);
          if (!r.ok) return setError(r.error);
          primeDriveCard(api, r.data.card);
          onLinked(r.data);
        }}
      />
      </Suspense>
      {error ? <p role="alert" className="px-2 py-1 text-sm text-danger-ink">{error}</p> : null}
    </>
  );
}

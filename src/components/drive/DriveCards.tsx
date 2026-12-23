"use client";

/*
 * Linked Drive files as cards (7.5 GW-6, GW-7): one component for a page block and a table cell. A card shows what THIS viewer is
 * allowed to see: details only when Google says they can open the file, otherwise the name and the one thing they can do next
 * (Request access, Connect Google, Allow viewing Drive, Reconnect, Check again). The server decides; this only draws it.
 * `DriveApiContext` lets the sandbox and tests run without Google; it defaults to the real server actions.
 */
import { setPreviewPictures, usePreviewPictures } from "./pictures";
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { browserToday } from "./app-text";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpRight, IconLink } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { clampPreviewHeight, googleConnectUrl, defaultPreviewHeight, PREVIEW_HEIGHT, type DriveCard } from "@/lib/drive";
import { previewUrl } from "@/server/drive-preview-actions";
import { attachLinkHere, linkDriveFile, requestAccess, resolveLinks } from "@/server/drive-actions";
import type { DriveResult } from "@/server/google/drive-action";
import type { PreviewAnswer } from "@/server/google/drive-preview";
import type { AccessRequestResult } from "@/server/google/drive-links";
import { useCopy } from "@/lib/use-copy";

const DrivePicker = lazy(() => import("./DrivePicker").then((m) => ({ default: m.DrivePicker }))); // the picker loads when first opened

export type DriveApi = {
  resolve: (pageId: string, linkIds: string[], fresh?: boolean) => Promise<DriveResult<DriveCard[]>>;
  request: (pageId: string, linkId: string, message: string | null) => Promise<DriveResult<AccessRequestResult>>;
  attach: (pageId: string, linkId: string) => Promise<DriveResult<null>>;
  link: (pageId: string, driveFileId: string) => Promise<DriveResult<{ linkId: string; card: DriveCard }>>;
  preview: (pageId: string, linkId: string, fresh?: boolean) => Promise<DriveResult<PreviewAnswer | null>>;
};
const REAL: DriveApi = {
  resolve: (pageId, linkIds, fresh) => resolveLinks({ pageId, linkIds, fresh }),
  request: (pageId, linkId, message) => requestAccess({ pageId, linkId, message }),
  attach: (pageId, linkId) => attachLinkHere({ pageId, linkId }),
  link: (pageId, driveFileId) => linkDriveFile({ pageId, driveFileId }),
  preview: (pageId, linkId, fresh) => previewUrl({ pageId, linkId, fresh }),
};
export const DriveApiContext = createContext<DriveApi>(REAL);

/* One store for the page: cards by link id, loaded in batches (a page with 200 links asks for the first 50 at once). ---------- */
type Store = { cards: Map<string, DriveCard>; failed: Set<string>; tried: Set<string>; listeners: Set<() => void>; queue: Map<string, string>; /* link id -> the page that shows it */ timer: ReturnType<typeof setTimeout> | null; version: number };
const stores = new WeakMap<DriveApi, Store>();
const storeOf = (api: DriveApi): Store => {
  let s = stores.get(api);
  if (!s) stores.set(api, (s = { cards: new Map(), failed: new Set(), tried: new Set(), listeners: new Set(), queue: new Map(), timer: null, version: 0 }));
  return s;
};
const emit = (s: Store) => (s.version++, s.listeners.forEach((l) => l()));
function load(api: DriveApi, ids: string[], pageId: string | null, fresh = false) {
  const s = storeOf(api);
  if (!pageId && ids.length) {
    ids.forEach((id) => s.failed.add(id)); // a link is only shown through a page the viewer can open
    return emit(s);
  }
  for (const id of ids) if (fresh || !s.cards.has(id)) s.queue.set(id, pageId!);
  if (s.timer || !s.queue.size) return;
  s.timer = setTimeout(async () => {
    s.timer = null;
    const page = s.queue.values().next().value as string;
    const batch = [...s.queue].filter(([, p]) => p === page).map(([id]) => id).slice(0, 50);
    batch.forEach((id) => s.queue.delete(id));
    const r = await api.resolve(page, batch, fresh);
    if (r.ok) {
      for (const c of r.data) s.cards.set(c.linkId, c);
      for (const id of batch) if (!r.data.some((c) => c.linkId === id)) s.failed.add(id); // a link this workspace doesn't have
    } else for (const id of batch) s.failed.add(id);
    emit(s);
    if (s.queue.size) load(api, [], page);
  }, 20);
}
/**
 * A pasted or copied Drive block has no row for its new page. An editor asks the server once per link per page per load to attach it
 * (the server checks their own Google access); true when it was attached and the card should be asked for again.
 */
export async function attachOnce(api: DriveApi, pageId: string, linkId: string): Promise<boolean> {
  const s = storeOf(api);
  const key = `${pageId}:${linkId}`;
  if (s.tried.has(key)) return false;
  s.tried.add(key);
  return (await api.attach(pageId, linkId)).ok;
}
/** The card for a link id, or "loading" until the first answer. `canEdit` lets an editor re-link a block pasted from another page. */
export function useDriveCard(linkId: string, pageId: string | null, canEdit = false): { card: DriveCard | null; missing: boolean; again: () => void } {
  const api = useContext(DriveApiContext);
  const s = storeOf(api);
  const snap = useSyncExternalStore((l) => (s.listeners.add(l), () => void s.listeners.delete(l)), () => s.version, () => 0);
  void snap;
  useEffect(() => {
    if (linkId) load(api, [linkId], pageId);
  }, [api, linkId, pageId]);
  const again = useCallback(() => {
    s.cards.delete(linkId);
    emit(s);
    load(api, [linkId], pageId, true);
  }, [api, s, linkId, pageId]);
  const missing = s.failed.has(linkId);
  useEffect(() => {
    if (missing && canEdit && pageId) void attachOnce(api, pageId, linkId).then((ok) => ok && (s.failed.delete(linkId), again()));
  }, [missing, canEdit, api, pageId, linkId, s, again]);
  return { card: s.cards.get(linkId) ?? null, missing, again };
}
/** Puts a card the server just returned (after linking) into the store so the block draws at once. */
export function primeDriveCard(api: DriveApi, card: DriveCard) {
  const s = storeOf(api);
  s.cards.set(card.linkId, card);
  emit(s);
}

export const bytes = (n: number | null) => (n === null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const here = () => (typeof window === "undefined" ? "/" : window.location.pathname + window.location.search);
const connectHref = (set: "connect" | "drive_view") => googleConnectUrl({ set, returnTo: here() });
// One compact card at every width: logo, name over its details, then the actions; what doesn't fit drops to a second line.
const shell = "flex min-h-14 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line bg-canvas px-3 py-2";
const iconAct = "btn inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-2 hover:bg-hover hover:text-ink max-[767px]:size-11";
/** The block's own buttons (Show preview, Copy to app, Change file) inside the card: beside the name on a wide card, a row under it on a phone. */
const slot = "flex flex-wrap items-center gap-0.5 max-sm:order-last max-sm:-mx-2 max-sm:basis-full";
const act = "max-[767px]:h-11";

export function DriveCardView({ linkId, pageId, className, canEdit, actions }: { linkId: string; pageId: string | null; className?: string; canEdit?: boolean; /** the host's own buttons, always shown in the card */ actions?: React.ReactNode }) {
  const copy = useCopy();
  const t = useTranslations("drive.card");
  const tKind = useTranslations("labels.drivePreview");
  const loc = useUserLocale();
  const api = useContext(DriveApiContext);
  const { card, missing, again } = useDriveCard(linkId, pageId, canEdit);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ to: string | null; already: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<HTMLParagraphElement>(null);

  if (missing) return <div className={cx(shell, className)}><span className="min-w-0 flex-1 text-sm text-ink-3">{t("unavailableLink")}</span>{actions ? <span className={slot}>{actions}</span> : null}</div>;
  if (!card)
    return (
      <SkeletonGroup className={cx(shell, className)} label={t("checking")}>
        <Skeleton className="size-6 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Skeleton className="h-3" w="40%" />
          <Skeleton className="h-2.5" w="24%" />
        </span>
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
  const Name = ({ muted, meta }: { muted?: boolean; meta?: string }) => (
    <span className="flex min-w-0 flex-1 basis-40 items-center gap-3">
      <ServiceLogo id="google_drive" size={24} decorative className={cx("shrink-0", muted && "opacity-45 grayscale")} />
      <span className="flex min-w-0 flex-col">
        <span className={cx("truncate text-sm font-medium", muted ? "text-ink-2" : "text-ink")} title={card.name}>{card.name}</span>
        {meta ? <span className={cx("num text-xs text-ink-3", !muted && "truncate")}>{meta}</span> : null}
      </span>
    </span>
  );
  // Why it can't be opened stands under the name, where an open card has its kind and date.
  const why = card.state === "trashed" ? t("trashed") : card.state === "unavailable" ? t("cannotCheck") : card.state === "no_access" && !(sent || card.request) ? t("noAccess") : "";

  if (card.state === "open" && card.open) {
    const o = card.open;
    const meta = [tKind(o.previewKind), bytes(o.sizeBytes), o.modifiedAt ? t("edited", { date: formatDate(o.modifiedAt, loc, browserToday()) }) : ""].filter(Boolean).join(" · ");
    return (
      <div className={cx(shell, className)}>
        <Name meta={meta} />
        {actions ? <span className={slot}>{actions}</span> : null}
        {o.openUrl ? (
          <span className="flex shrink-0 items-center gap-0.5 max-sm:-mr-1.5">
            <Tooltip content={t("openTip")}>
              <a href={o.openUrl} target="_blank" rel="noopener noreferrer" aria-label={t("openNamed", { name: card.name })} className={iconAct}>
                <IconArrowUpRight size={16} />
              </a>
            </Tooltip>
            <Tooltip content={t("copyLink")}>
              <button type="button" aria-label={t("copyLink")} className={iconAct} onClick={() => void copy(o.openUrl!.replace(/[?&]authuser=[^&]*/, ""))}>
                <IconLink size={16} />
              </button>
            </Tooltip>
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className={cx(shell, className)} data-state={card.state}>
      <Name muted meta={why} />
      {card.state === "external" ? (
        card.openUrl ? (
          <Button size="sm" variant="secondary" className={act} asChild>
            <a href={card.openUrl} target="_blank" rel="noopener noreferrer">
              {t("openGoogle")}
            </a>
          </Button>
        ) : null
      ) : card.state === "trashed" ? null : card.state === "not_connected" ? (
        <Button size="sm" variant="secondary" className={act} onClick={() => (window.location.href = connectHref("connect"))}>
          {t("connect")}
        </Button>
      ) : card.state === "needs_reconnect" ? (
        <Button size="sm" variant="secondary" className={act} onClick={() => (window.location.href = connectHref("connect"))}>
          {t("reconnect")}
        </Button>
      ) : card.state === "scope_missing" ? (
        <Button size="sm" variant="secondary" className={act} onClick={() => (window.location.href = connectHref("drive_view"))}>
          {t("allowViewing")}
        </Button>
      ) : card.state === "unavailable" ? (
        <Button size="sm" variant="ghost" className={act} onClick={again}>
          {t("tryAgain")}
        </Button>
      ) : (
        /* no_access */ <>
          {sent || card.request ? (
            <p ref={live} role="status" className="text-sm text-ink-2">
              {t("requested", { detail: (sent?.to ?? card.request?.to) ? t("notified", { name: (sent?.to ?? card.request?.to)! }) : "." })}
            </p>
          ) : null}
          {!asking && !(sent || card.request) && pageId ? (
            <Button size="sm" variant="secondary" className={act} onClick={() => setAsking(true)}>
              {t("requestAccess")}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" className={act} onClick={again}>
            {t("checkAgain")}
          </Button>
        </>
      )}
      {asking ? (
        <form className="flex w-full items-center gap-2 py-1" onSubmit={(e) => (e.preventDefault(), void send())}>
          <Input aria-label={t("noteLabel")} autoFocus maxLength={300} placeholder={t("notePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAsking(false))} />
          <Button type="submit" variant="primary" size="sm" className={act} loading={busy}>
            {t("send")}
          </Button>
          <Button type="button" variant="ghost" size="sm" className={act} onClick={() => setAsking(false)}>
            {t("cancel")}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="w-full text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {actions ? <span className={slot}>{actions}</span> : null}
    </div>
  );
}

/** The picker plus the link step, for the Files cell and the Drive block: pick a file, link it to `pageId`, hand back the card. Errors show inside the picker's host as an alert. */
export function DriveAddPicker({ pageId, open, onOpenChange, onLinked }: { pageId: string; open: boolean; onOpenChange: (o: boolean) => void; onLinked: (link: { linkId: string; card: DriveCard }) => void }) {
  const t = useTranslations("drive.card");
  const api = useContext(DriveApiContext);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Suspense fallback={null}>
      <DrivePicker
        open={open}
        onOpenChange={onOpenChange}
        mode="file"
        title={t("addFromDrive")}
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

/* Previews (GW-9, GW-12) ------------------------------------------------------------------------------------------- */
const EAGER_PREVIEWS = 3;
const slots = new Map<string, number>(); // previews loaded without a click, per page: one counter, released on unmount
function useEagerSlot(pageId: string | null) {
  const [eager, setEager] = useState(false);
  useEffect(() => {
    const k = pageId ?? "";
    if ((slots.get(k) ?? 0) >= EAGER_PREVIEWS) return;
    slots.set(k, (slots.get(k) ?? 0) + 1);
    setEager(true);
    return () => void slots.set(k, Math.max(0, (slots.get(k) ?? 1) - 1));
  }, [pageId]);
  return eager;
}
const contentSrc = (linkId: string, pageId: string, thumb = false) => `/api/drive/content/${linkId}?pageId=${pageId}${thumb ? "&v=thumb" : ""}`;

/** A Drive image shown like an uploaded one: the server streams it with this viewer's token (never stored). */
export function DriveImage({ linkId, pageId, name, thumb, className }: { linkId: string; pageId: string | null; name: string; thumb?: boolean; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !pageId) return <span className="text-sm text-ink-3">{name}</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={contentSrc(linkId, pageId, thumb)} alt={name} loading="lazy" className={cx("max-h-[70vh] max-w-full rounded-md", className)} onError={() => setFailed(true)} />;
}

/** A block's bottom edge: drag, or the arrow keys, sets its height between 200 and 1,200 px (GW-8, GW-9). */
export function HeightHandle({ label, value, onChange, onCommit }: { label: string; value: number; onChange: (n: number) => void; onCommit?: (n: number) => void }) {
  const drag = useRef<{ y: number; h: number; now: number } | null>(null);
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={PREVIEW_HEIGHT.min}
      aria-valuemax={PREVIEW_HEIGHT.max}
      aria-valuenow={value}
      className="-mt-1 flex h-3 cursor-ns-resize touch-none items-center justify-center max-[767px]:h-11"
      onPointerDown={(e) => ((drag.current = { y: e.clientY, h: value, now: value }), e.currentTarget.setPointerCapture(e.pointerId))}
      onPointerMove={(e) => drag.current && onChange((drag.current.now = clampPreviewHeight(drag.current.h + e.clientY - drag.current.y)))}
      onPointerUp={() => {
        if (drag.current && drag.current.now !== drag.current.h) onCommit?.(drag.current.now);
        drag.current = null;
      }}
      onKeyDown={(e) => {
        const d = e.key === "ArrowDown" ? 40 : e.key === "ArrowUp" ? -40 : 0;
        if (!d) return;
        e.preventDefault();
        const n = clampPreviewHeight(value + d);
        onChange(n);
        onCommit?.(n);
      }}
    >
      <span className="h-1 w-10 rounded-full bg-line-strong" />
    </div>
  );
}

/**
 * Google's own viewer for an open file, in a sandboxed frame. Only rendered for a viewer whose card is `open`, and the address
 * itself comes from the server only for them. The first 3 per page load alone; the rest wait for a click.
 */
export function DrivePreviewView({ card, pageId, height, onHeight, canEdit, actions }: { card: DriveCard; pageId: string | null; height?: number; onHeight?: (h: number) => void; canEdit?: boolean; /** the host's own buttons, at the end of the row under the preview */ actions?: React.ReactNode }) {
  const t = useTranslations("drive.preview");
  const api = useContext(DriveApiContext);
  const o = card.open!;
  const eager = useEagerSlot(pageId);
  const [clicked, setClicked] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [asImage, setAsImage] = useState(false);
  const pictures = usePreviewPictures();
  const still = asImage || pictures;
  const [h, setH] = useState(() => clampPreviewHeight(height, defaultPreviewHeight(o.previewKind)));
  const on = eager || clicked;
  useEffect(() => setH(clampPreviewHeight(height, defaultPreviewHeight(o.previewKind))), [height, o.previewKind]);
  useEffect(() => {
    if (!on || still) return;
    let live = true;
    if (!pageId) return;
    void api.preview(pageId, card.linkId).then((r) => live && setUrl(r.ok && r.data?.state === "open" ? r.data.url : null));
    return () => void (live = false);
  }, [api, card.linkId, pageId, on, still]);
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <div className="relative w-full overflow-hidden rounded-md border border-line bg-canvas" style={{ height: h }}>
        {still ? (
          <DriveImage linkId={card.linkId} pageId={pageId} name={card.name} thumb className="size-full max-h-none rounded-none object-contain" />
        ) : !on ? (
          <button type="button" className="flex size-full flex-col items-center justify-center gap-2 text-sm text-ink-2 hover:bg-hover" onClick={() => setClicked(true)}>
            <ServiceLogo id="google_drive" size={24} decorative />
            <span className="max-w-full truncate px-3 font-medium text-ink">{card.name}</span>
            {t("clickToLoad")}
          </button>
        ) : url ? (
          <iframe src={url} title={t("title", { name: card.name })} sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" loading="lazy" className="size-full border-0" />
        ) : (
          <Skeleton className="size-full" />
        )}
      </div>
      <HeightHandle label={t("height")} value={h} onChange={setH} onCommit={onHeight} />
      <div className="flex flex-wrap items-center gap-1 text-xs text-ink-3">
        {o.openUrl ? (
          <Tooltip content={t("notLoading")}>
            <a href={o.openUrl} target="_blank" rel="noopener noreferrer" className="btn inline-flex items-center gap-1 rounded-sm px-2 py-1 hover:bg-hover hover:text-ink max-[767px]:h-11">
              {t("openGoogle")} <IconArrowUpRight size={12} />
            </a>
          </Tooltip>
        ) : null}
        {o.previewKind !== "image" && on && !pictures ? (
          <Button size="sm" variant="ghost" className={act} onClick={() => setAsImage((v) => !v)}>
            {asImage ? t("live") : t("image")}
          </Button>
        ) : null}
        {/* Someone who can edit has it in the block menu; a reader has no block menu. */}
        {!canEdit && o.previewKind !== "image" ? (
          <Button size="sm" variant="ghost" className={act} aria-pressed={pictures} title={t("asPicturesHint")} onClick={() => setPreviewPictures(!pictures)}>
            {t("asPictures")}
          </Button>
        ) : null}
        {actions ? <span className="ml-auto flex flex-wrap items-center gap-0.5 max-sm:ml-0">{actions}</span> : null}
      </div>
    </div>
  );
}

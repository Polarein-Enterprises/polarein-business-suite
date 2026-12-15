"use client";

/*
 * WS-15 cover, on pages and teamspace headers: an uploaded image or a built-in cover (src/lib/page-options.ts).
 * The picker is Notion's: Gallery, Upload and Link tabs, Random and Remove top right. Gallery tiles are 3:1,
 * like the band, and arrow keys move between them. Links are fetched into uploads on the server
 * (coverFromLink), so no cover hotlinks another site. Hover on the cover shows Change cover and Reposition
 * (images: drag up or down, then Save). Locked: cover only.
 *
 * Hero: the icon and title (a teamspace's logo, name and meta line) can be dragged up onto the cover by the
 * grip or the icon, snapping to the margins, thirds and centre (dropHero). Dropped outside the cover, it goes
 * back below. On the cover the text turns dark or light by the cover's tone; uploads get a soft scrim.
 * ponytail: no Unsplash tab; it needs an API key and a server proxy. Add it with those.
 */
import { Popover as RP, Tabs } from "radix-ui";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Lines, Rect } from "@/lib/board-snap";
import { COVER_GALLERY, COVER_GROUPS, coverTone, dropHero, galleryCover, placeHero, type HeroAlign, type HeroPos } from "@/lib/page-options";
import { MAX_UPLOAD_BYTES } from "@/lib/files";
import { uploadFile } from "@/lib/upload-client";
import { ICON_IMAGE_TYPES } from "@/lib/teamspace-icon";
import { coverFromLink, setTeamspaceCover } from "@/server/covers";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconCheck, IconGrip, IconUpload } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

export type CoverValue = { url: string | null; position: number };
type CoverPatch = { coverUrl?: string | null; coverPosition?: number };

/** A gallery cover at random, never the one already showing. */
export const randomGalleryCover = (current?: string | null) => {
  const now = galleryCover(current)?.id;
  const pool = COVER_GALLERY.filter((c) => c.id !== now);
  return `gallery:${pool[Math.floor(Math.random() * pool.length)].id}`;
};

const tabClass = "-mb-px h-8 border-b-2 border-transparent px-1 text-sm font-medium text-ink-3 transition-colors hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink";
const isHeic = (f: File) => /^image\/hei[cf]$/.test(f.type) || /\.hei[cf]$/i.test(f.name);
const Alert = ({ text }: { text: string }) =>
  text ? (
    <p role="alert" className="text-sm text-danger-ink">
      {text}
    </p>
  ) : null;

/** Arrow keys across the tile grid by position, so rows of different lengths still line up. Home and End jump. */
function moveInGrid(e: KeyboardEvent<HTMLElement>) {
  const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-cover-tile]")];
  const from = tiles.indexOf(document.activeElement as HTMLElement);
  if (from < 0) return;
  let to: HTMLElement | undefined;
  if (e.key === "ArrowLeft") to = tiles[from - 1];
  else if (e.key === "ArrowRight") to = tiles[from + 1];
  else if (e.key === "Home") to = tiles[0];
  else if (e.key === "End") to = tiles.at(-1);
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const r = tiles[from].getBoundingClientRect(), down = e.key === "ArrowDown";
    const rows = tiles.map((t) => t.getBoundingClientRect()).map((b, i) => ({ i, b })).filter(({ b }) => (down ? b.top > r.bottom - 1 : b.bottom < r.top + 1));
    const rowTop = down ? Math.min(...rows.map(({ b }) => b.top)) : Math.max(...rows.map(({ b }) => b.top));
    const row = rows.filter(({ b }) => Math.abs(b.top - rowTop) < 2);
    const x = r.left + r.width / 2;
    to = tiles[row.sort((a, b) => Math.abs(a.b.left + a.b.width / 2 - x) - Math.abs(b.b.left + b.b.width / 2 - x))[0]?.i];
  } else return;
  e.preventDefault();
  if (to) (to.focus(), to.scrollIntoView({ block: "nearest" }));
}

/** Gallery, Upload and Link in a popover opened from `trigger`. `value` is the current cover, ticked. `pageId` files an upload under the page. */
export function CoverPicker({ pageId, value, trigger, onPick, onRemove }: { pageId?: string; value?: string | null; trigger: ReactNode; onPick: (url: string) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const pick = (url: string) => {
    onPick(url);
    setOpen(false);
  };
  const selected = galleryCover(value)?.id;
  const tabStop = selected ?? COVER_GALLERY[0].id;
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger asChild>{trigger}</RP.Trigger>
      <RP.Portal>
        <RP.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            // Focus the ticked tile, so arrow keys start from the cover you have.
            const tile = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(`[data-cover-tile][tabindex="0"]`);
            if (tile) (e.preventDefault(), tile.focus(), tile.scrollIntoView({ block: "center" }));
          }}
          className="pop-in z-50 w-[480px] max-w-[calc(100vw-24px)] rounded-md bg-overlay p-3 shadow-md"
        >
          <Tabs.Root defaultValue="gallery">
            <div className="flex items-center justify-between gap-2 border-b border-line">
              <Tabs.List aria-label="Cover source" className="flex gap-3">
                <Tabs.Trigger value="gallery" className={tabClass}>Gallery</Tabs.Trigger>
                <Tabs.Trigger value="upload" className={tabClass}>Upload</Tabs.Trigger>
                <Tabs.Trigger value="link" className={tabClass}>Link</Tabs.Trigger>
              </Tabs.List>
              <div className="flex gap-1">
                <button type="button" onClick={() => pick(randomGalleryCover(value))} className="my-0.5 h-7 rounded-sm px-2 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
                  Random
                </button>
                {onRemove ? (
                  <button type="button" onClick={() => (onRemove(), setOpen(false))} className="my-0.5 h-7 rounded-sm px-2 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
            <Tabs.Content value="gallery" onKeyDown={moveInGrid} className="flex max-h-[min(440px,60dvh)] flex-col gap-4 overflow-y-auto pt-3 pb-1 outline-none">
              {COVER_GROUPS.map(({ group, label }) => (
                <section key={group} aria-label={label} className="flex flex-col gap-2">
                  <h3 className="text-xs font-medium text-ink-3">{label}</h3>
                  <div className="grid grid-cols-3 gap-2">
                    {COVER_GALLERY.filter((c) => c.group === group).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        data-cover-tile
                        tabIndex={c.id === tabStop ? 0 : -1}
                        aria-label={`${c.label} cover`}
                        aria-pressed={c.id === selected}
                        title={c.label}
                        onClick={() => pick(`gallery:${c.id}`)}
                        className={cx(
                          "group/tile relative aspect-[3/1] overflow-hidden rounded-sm border outline-offset-2 transition-[border-color,box-shadow] focus-visible:outline-2 focus-visible:outline-(--accent-mark)",
                          c.id === selected ? "border-accent ring-2 ring-accent-soft" : "border-line hover:border-line-strong hover:shadow-sm",
                        )}
                      >
                        <span aria-hidden style={{ background: c.css }} className="absolute inset-0 transition-transform duration-300 ease-out group-hover/tile:scale-[1.08] motion-reduce:transition-none motion-reduce:group-hover/tile:scale-100" />
                        {c.id === selected ? (
                          <span aria-hidden className={cx("absolute top-1 right-1 grid size-4 place-items-center rounded-full", c.light ? "bg-black/75 text-white" : "bg-white text-black")}>
                            <IconCheck size={12} />
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </Tabs.Content>
            <Tabs.Content value="upload" className="pt-3 outline-none">
              <UploadTab pageId={pageId} onDone={pick} />
            </Tabs.Content>
            <Tabs.Content value="link" className="pt-3 outline-none">
              <LinkTab pageId={pageId} onDone={pick} />
            </Tabs.Content>
          </Tabs.Root>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function UploadTab({ pageId, onDone }: { pageId?: string; onDone: (url: string) => void }) {
  const inputId = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const choose = async (f: File | undefined) => {
    setError("");
    if (!f) return;
    if (!ICON_IMAGE_TYPES.includes(f.type) && !isHeic(f)) return setError("Use a PNG, JPEG, WebP, GIF or HEIC image.");
    setBusy(true);
    try {
      onDone(await uploadFile(f, pageId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void choose(e.dataTransfer.files[0]);
  };
  return (
    <div className="flex flex-col gap-3">
      <label
        htmlFor={inputId}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cx("flex h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed p-3 text-center text-sm transition-colors", over ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-field text-ink-2 hover:bg-hover hover:text-ink", busy && "pointer-events-none opacity-45")}
      >
        <IconUpload size={18} />
        <span>{busy ? "Uploading…" : "Drop an image here, or choose a file"}</span>
        <span className="text-xs text-ink-3">PNG, JPEG, WebP, GIF or HEIC, up to {MAX_UPLOAD_BYTES / 1024 / 1024} MB. Wide images work best.</span>
      </label>
      <input id={inputId} type="file" accept={[...ICON_IMAGE_TYPES, "image/heic", "image/heif", ".heic", ".heif"].join(",")} className="sr-only" onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
      <Alert text={error} />
    </div>
  );
}

function LinkTab({ pageId, onDone }: { pageId?: string; onDone: (url: string) => void }) {
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        if (!/^https:\/\//i.test(link.trim())) return setError("Paste an https image link.");
        setBusy(true);
        const r = await coverFromLink(link.trim(), pageId ?? null).catch(() => ({ ok: false as const, error: "Couldn't fetch that image. Try again." }));
        setBusy(false);
        if (r.ok) onDone(r.data);
        else setError(r.error);
      }}
    >
      <Input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" aria-label="Image link" autoFocus />
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-ink-3">Works with any https image. PBS keeps a copy.</span>
        <Button type="submit" variant="primary" size="sm" disabled={busy || !link.trim()}>
          {busy ? "Fetching…" : "Submit"}
        </Button>
      </div>
      <Alert text={error} />
    </form>
  );
}

/** The cover band. `pageId` is optional: teamspace covers have no page. `slotRef` gets the band, for a hero laid over it; `heroControls` join its hover bar. */
export function PageCover({
  pageId,
  cover,
  locked,
  onChange,
  slotRef,
  heroControls,
}: {
  pageId?: string;
  cover: CoverValue;
  locked: boolean;
  onChange: (patch: CoverPatch) => void;
  slotRef?: (el: HTMLDivElement | null) => void;
  heroControls?: ReactNode;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const drag = useRef<{ y: number; start: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    slotRef?.(box.current);
    return () => slotRef?.(null);
  }, [slotRef, cover.url]);
  if (!cover.url) return null;
  const gallery = galleryCover(cover.url);
  const position = draft ?? cover.position;
  const repositioning = draft !== null;
  return (
    <div
      ref={box}
      className={cx("group/cover relative h-[180px] w-full overflow-hidden min-[768px]:h-[240px]", repositioning && "cursor-ns-resize touch-none select-none")}
      style={gallery ? { background: gallery.css } : undefined}
      onPointerDown={(e) => {
        // Buttons keep their clicks: capturing the pointer would send the click to the cover instead.
        if (!repositioning || (e.target as HTMLElement).closest("button")) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, start: position };
      }}
      onPointerMove={(e) => {
        if (!drag.current || !box.current) return;
        // Dragging down shows more of the top, like Notion: the focus point moves against the pointer.
        const delta = ((e.clientY - drag.current.y) / box.current.clientHeight) * 100;
        setDraft(Math.min(100, Math.max(0, drag.current.start - delta)));
      }}
      onPointerUp={() => (drag.current = null)}
    >
      {gallery ? null : <img src={cover.url} alt="" draggable={false} referrerPolicy="no-referrer" className="size-full object-cover" style={{ objectPosition: `center ${position}%` }} />}
      {/* Pale covers ease into the black page below. */}
      {gallery?.light ? <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-linear-to-b from-transparent to-black/25" /> : null}
      {repositioning ? <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]">Drag the image up or down</p> : null}
      {locked ? null : (
        <div
          className={cx(
            "absolute right-3 z-10 flex max-w-[calc(100%-24px)] flex-wrap justify-end gap-1 rounded-md bg-overlay/95 p-1 shadow-md backdrop-blur-sm transition-opacity",
            // With a title on the cover the bar moves to the top, out of the way of where titles usually sit.
            heroControls ? "top-3" : "bottom-3",
            repositioning ? "" : "opacity-0 group-hover/cover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          {repositioning ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" onClick={() => (onChange({ coverPosition: draft }), setDraft(null))}>
                Save position
              </Button>
            </>
          ) : (
            <>
              <CoverPicker pageId={pageId} value={cover.url} onPick={(url) => onChange({ coverUrl: url })} onRemove={() => onChange({ coverUrl: null })} trigger={<Button size="sm" variant="ghost">Change cover</Button>} />
              {gallery ? null : (
                <Button size="sm" variant="ghost" onClick={() => setDraft(cover.position)}>
                  Reposition
                </Button>
              )}
              {heroControls}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const ITEMS: Record<HeroAlign, CSSProperties["alignItems"]> = { left: "flex-start", center: "center", right: "flex-end" };
const ALIGN_X: Record<HeroAlign, number> = { left: 0, center: 50, right: 100 };

/** Ink colours for text over a cover: the app's ink tokens, overridden for the block. */
function toneStyle(tone: "light" | "dark" | "image", shadow?: boolean): CSSProperties {
  const light = tone === "light";
  const rgb = light ? "23 24 27" : "255 255 255";
  return {
    ["--ink" as string]: `rgb(${rgb})`,
    ["--ink-2" as string]: `rgb(${rgb} / 0.8)`,
    ["--ink-3" as string]: `rgb(${rgb} / 0.62)`,
    color: `rgb(${rgb})`,
    textShadow: shadow ? (light ? "0 1px 14px rgb(255 255 255 / 0.7)" : "0 1px 2px rgb(0 0 0 / 0.6), 0 2px 8px rgb(0 0 0 / 0.55), 0 4px 24px rgb(0 0 0 / 0.5)") : undefined,
  };
}

/**
 * A hero laid over a cover: absolutely placed inside its parent (the cover band) by placeHero, measured so it
 * stays inside the safe margin at any width. Used read-only on the public share page too.
 */
export function HeroBox({ pos, cover, className, style, children }: { pos: HeroPos; cover: string | null; className?: string; style?: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const tone = coverTone(cover);
  useLayoutEffect(() => {
    const el = ref.current, band = el?.parentElement;
    if (!el || !band) return;
    const place = () => setAt(placeHero(pos, { w: band.clientWidth, h: band.clientHeight }, { w: el.offsetWidth, h: el.offsetHeight }));
    place();
    const ro = new ResizeObserver(place);
    ro.observe(band);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pos]);
  return (
    <div
      ref={ref}
      style={{ ...toneStyle(tone, pos.shadow), ...style, left: at?.x ?? 0, top: at?.y ?? 0, visibility: at ? undefined : "hidden", textAlign: pos.align, alignItems: ITEMS[pos.align] }}
      className={cx("absolute isolate z-[5] flex max-w-[calc(100%-32px)] flex-col [&_textarea]:[text-align:inherit] [&_textarea]:[text-shadow:inherit]", className)}
    >
      {/* Uploads can be anything: a soft shade behind the text keeps it readable. */}
      {tone === "image" ? <span aria-hidden className="pointer-events-none absolute -inset-8 -z-10 bg-[radial-gradient(closest-side,rgb(0_0_0/0.42),transparent)]" /> : null}
      {children}
    </div>
  );
}

type HeroDrag = { dx: number; dy: number; w: number; h: number; x0: number; y0: number; moved: boolean };

/**
 * The icon and title block: below the cover, or on it at `pos`. People who can edit drag it by the grip or by
 * anything marked `data-hero-drag` (the icon); a click on the grip puts it on the cover bottom left, and arrow
 * keys on the grip nudge it. `onCoverClassName` sizes the block on the cover.
 */
export function CoverHero({
  slot,
  cover,
  pos,
  editable,
  onChange,
  className,
  onCoverClassName,
  children,
}: {
  slot: HTMLElement | null;
  cover: string | null;
  pos: HeroPos | null;
  editable: boolean;
  onChange: (pos: HeroPos | null) => void;
  className?: string;
  onCoverClassName?: string;
  children: ReactNode;
}) {
  const swallowClick = useRef(false);
  const [ghost, setGhost] = useState<{ rect: Rect; guides: Lines } | null>(null);
  const onCover = Boolean(slot && cover && pos);
  const canDrag = editable && Boolean(slot && cover);

  const measure = (e: { clientX: number; clientY: number }, s: HeroDrag) => {
    const c = slot!.getBoundingClientRect();
    const inside = e.clientX >= c.left && e.clientX <= c.right && e.clientY >= c.top && e.clientY <= c.bottom;
    const box = { x: e.clientX - s.dx - c.left, y: e.clientY - s.dy - c.top, w: s.w, h: s.h };
    return inside ? dropHero(box, { w: c.width, h: c.height }, pos?.align ?? "left", pos?.shadow) : null;
  };
  /* The drag follows the pointer on the window, so a fast move that leaves the small icon still counts, and a plain click still reaches the icon picker or the grip. */
  const handlers = canDrag
    ? {
        onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
          if (e.button !== 0 || !(e.target as Element).closest("[data-hero-drag]")) return;
          // The box that will land on the cover: the placed block, or below the cover the content itself (not the grip, not the row it fills).
          const parts = onCover ? [e.currentTarget.parentElement!] : [...e.currentTarget.children].filter((c) => !c.matches("button[data-hero-drag]"));
          const rs = parts.map((p) => p.getBoundingClientRect());
          const left = Math.min(...rs.map((b) => b.left)), top = Math.min(...rs.map((b) => b.top));
          const s: HeroDrag = { dx: e.clientX - left, dy: e.clientY - top, w: Math.max(...rs.map((b) => b.right)) - left, h: Math.max(...rs.map((b) => b.bottom)) - top, x0: e.clientX, y0: e.clientY, moved: false };
          const move = (ev: globalThis.PointerEvent) => {
            if (!s.moved && Math.hypot(ev.clientX - s.x0, ev.clientY - s.y0) < 4) return;
            s.moved = true;
            const d = measure(ev, s);
            setGhost(d ? { rect: d.rect, guides: d.guides } : null);
          };
          const end = (ev: globalThis.PointerEvent) => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", end);
            window.removeEventListener("pointercancel", end);
            setGhost(null);
            if (!s.moved || ev.type === "pointercancel") return;
            // The drag ends in a click on the icon or grip; it isn't one. Clicks fire before timers, so this only eats that one.
            swallowClick.current = true;
            setTimeout(() => (swallowClick.current = false));
            const d = measure(ev, s);
            if (d) onChange(d.pos);
            else if (pos) onChange(null); // dropped off the cover: back below it
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", end);
          window.addEventListener("pointercancel", end);
        },
        // An image in the icon would start a native drag, which cancels the pointer.
        onDragStart: (e: DragEvent) => e.preventDefault(),
        onClickCapture: (e: ReactMouseEvent) => {
          if (swallowClick.current) (e.preventDefault(), e.stopPropagation(), (swallowClick.current = false));
        },
      }
    : {};

  const nudge = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!pos) return;
    const step = e.shiftKey ? 10 : 2;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const c = (v: number) => Math.min(100, Math.max(0, Math.round(v * 10) / 10));
    onChange({ ...pos, x: c(pos.x + d[0]), y: c(pos.y + d[1]) });
  };

  const content = (
    <div {...handlers} className={cx("group/hero relative flex flex-col gap-3", onCover ? "w-full" : className, ghost && "opacity-40")} style={onCover ? { alignItems: "inherit" } : undefined}>
      {canDrag ? (
        <button
          type="button"
          data-hero-drag
          aria-label={pos ? "Move the title on the cover. Arrow keys nudge it; drag it off the cover to put it back below." : "Put the title on the cover. Drag to place it."}
          title={pos ? "Drag to move; drop below the cover to put it back" : "Drag onto the cover"}
          onClick={() => (pos ? undefined : onChange({ x: 0, y: 100, align: "left" }))}
          onKeyDown={nudge}
          className="absolute top-1 right-0 z-10 grid size-6 cursor-grab touch-none place-items-center rounded-sm text-ink-4 opacity-0 transition-[opacity,color,background-color] group-hover/hero:opacity-100 hover:bg-hover hover:text-ink-2 focus-visible:opacity-100 active:cursor-grabbing pointer-coarse:opacity-100 min-[768px]:right-auto min-[768px]:-left-7"
        >
          <IconGrip size={16} />
        </button>
      ) : null}
      {children}
    </div>
  );
  const light = coverTone(cover) === "light";
  return (
    <>
      {onCover ? createPortal(<HeroBox pos={pos!} cover={cover} className={onCoverClassName}>{content}</HeroBox>, slot!) : content}
      {ghost && slot
        ? createPortal(
            <div aria-hidden className={cx("pointer-events-none absolute inset-0 z-[6]", light ? "text-black/70" : "text-white/80")}>
              {ghost.guides.x.map((x) => <div key={`x${x}`} className="absolute inset-y-0 w-px bg-current" style={{ left: x }} />)}
              {ghost.guides.y.map((y) => <div key={`y${y}`} className="absolute inset-x-0 h-px bg-current" style={{ top: y }} />)}
              <div className="absolute rounded-sm border border-dashed border-current" style={{ left: ghost.rect.x, top: ghost.rect.y, width: ghost.rect.w, height: ghost.rect.h }} />
            </div>,
            slot,
          )
        : null}
    </>
  );
}

/** The hero's buttons in the cover's hover bar: align, shadow, and back below the cover. */
export function HeroControls({ pos, onChange }: { pos: HeroPos; onChange: (pos: HeroPos | null) => void }) {
  const on = "bg-active text-ink";
  return (
    <div role="group" aria-label="Title on the cover" className="flex flex-wrap items-center gap-0.5 border-l border-line pl-1.5">
      {/* Phones keep the bar to one row: there the grip places the title, and alignment follows from where it lands. */}
      {(["left", "center", "right"] as const).map((a) => (
        <Button key={a} size="sm" variant="ghost" aria-pressed={pos.align === a} className={cx("max-[767px]:hidden", pos.align === a && on)} onClick={() => onChange({ ...pos, align: a, x: ALIGN_X[a] })}>
          {a === "left" ? "Left" : a === "center" ? "Centre" : "Right"}
        </Button>
      ))}
      <Button size="sm" variant="ghost" aria-pressed={Boolean(pos.shadow)} className={cx("max-[767px]:hidden", pos.shadow && on)} onClick={() => onChange(pos.shadow ? { x: pos.x, y: pos.y, align: pos.align } : { ...pos, shadow: true })}>
        Shadow
      </Button>
      <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
        Move below cover
      </Button>
    </div>
  );
}

/**
 * /t/[id]: the teamspace cover above the header. `children` is the identity (logo, name, meta line), which can
 * go on the cover; `actions` stay at the header's end. "Add cover" shows on hover over the header. Saves straight away.
 */
export function TeamspaceCover({
  teamspaceId,
  url,
  position,
  titlePos,
  canEdit,
  actions,
  children,
}: {
  teamspaceId: string;
  url: string | null;
  position: number;
  titlePos: HeroPos | null;
  canEdit: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [cover, setCover] = useState<CoverValue>({ url, position });
  const [hero, setHero] = useState(titlePos);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => setHero(titlePos), [titlePos]);
  const change = async (patch: CoverPatch) => {
    const prev = cover;
    setCover((c) => ({ url: patch.coverUrl !== undefined ? patch.coverUrl : c.url, position: patch.coverUrl !== undefined ? 50 : (patch.coverPosition ?? c.position) }));
    const r = await setTeamspaceCover(teamspaceId, patch);
    if (!r.ok) (setCover(prev), alert(r.error));
  };
  const moveHero = async (p: HeroPos | null) => {
    const prev = hero;
    setHero(p);
    const r = await setTeamspaceCover(teamspaceId, { titlePos: p });
    if (!r.ok) (setHero(prev), alert(r.error));
  };
  return (
    <div className="group/header flex flex-col gap-3">
      {cover.url ? (
        <div className="overflow-hidden rounded-md">
          <PageCover cover={cover} locked={!canEdit} onChange={change} slotRef={setSlot} heroControls={hero ? <HeroControls pos={hero} onChange={moveHero} /> : null} />
        </div>
      ) : canEdit ? (
        <div className="-mb-2 flex h-7 opacity-0 transition-opacity group-hover/header:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => void change({ coverUrl: randomGalleryCover() })}>
            Add cover
          </Button>
        </div>
      ) : null}
      <header className="flex items-start gap-4">
        <CoverHero slot={slot} cover={cover.url} pos={hero} editable={canEdit} onChange={moveHero} className="min-w-0 flex-1" onCoverClassName="w-max">
          {children}
        </CoverHero>
        {actions ? <div className="ml-auto">{actions}</div> : null}
      </header>
    </div>
  );
}

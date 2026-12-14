"use client";

/*
 * WS-15 page cover: an uploaded image or a built-in monochrome gradient/pattern (src/lib/page-options.ts).
 * Hover shows Change, Reposition (images: drag up or down, then Save) and Remove. Locked pages show the cover only.
 */
import { Popover as RP } from "radix-ui";
import { useRef, useState, type ReactNode } from "react";
import { COVER_GALLERY, galleryCover } from "@/lib/page-options";
import { uploadFile } from "@/lib/upload-client";
import { ICON_IMAGE_TYPES } from "@/lib/teamspace-icon";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";

export type CoverValue = { url: string | null; position: number };

export const randomGalleryCover = () => `gallery:${COVER_GALLERY[Math.floor(Math.random() * COVER_GALLERY.length)].id}`;

/** Gallery and Upload, in a popover opened from `trigger`. */
export function CoverPicker({ pageId, trigger, onPick }: { pageId: string; trigger: ReactNode; onPick: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = (url: string) => {
    onPick(url);
    setOpen(false);
  };
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setError(""))}>
      <RP.Trigger asChild>{trigger}</RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={6} collisionPadding={12} className="pop-in z-50 flex w-[360px] max-w-[calc(100vw-24px)] flex-col gap-3 rounded-md border border-line bg-canvas p-3">
          <p className="text-xs text-ink-3">Gallery</p>
          <div className="grid grid-cols-4 gap-2">
            {COVER_GALLERY.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-label={`${c.label} cover`}
                title={c.label}
                onClick={() => pick(`gallery:${c.id}`)}
                style={{ background: c.css }}
                className="h-12 rounded-xs border border-line hover:border-ink-3 focus-visible:border-ink"
              />
            ))}
          </div>
          <div className="flex items-center gap-2 border-t border-line pt-3">
            <label className={cx("inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-sm border border-line-strong px-2.5 text-sm text-ink-2 hover:text-ink", busy && "pointer-events-none opacity-45")}>
              {busy ? "Uploading…" : "Upload image"}
              <input
                type="file"
                accept={ICON_IMAGE_TYPES.join(",")}
                className="sr-only"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  if (!ICON_IMAGE_TYPES.includes(file.type)) return setError("Use a PNG, JPEG, WebP or GIF image.");
                  setBusy(true);
                  try {
                    pick(await uploadFile(file, pageId));
                  } catch (err) {
                    setError((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              />
            </label>
            <span className="text-xs text-ink-3">PNG, JPEG, WebP or GIF. Wide images work best.</span>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-off-track-ink">
              {error}
            </p>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

export function PageCover({ pageId, cover, locked, onChange }: { pageId: string; cover: CoverValue; locked: boolean; onChange: (patch: { coverUrl?: string | null; coverPosition?: number }) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  const drag = useRef<{ y: number; start: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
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
      {gallery ? null : <img src={cover.url} alt="" draggable={false} className="size-full object-cover" style={{ objectPosition: `center ${position}%` }} />}
      {repositioning ? <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-ink drop-shadow">Drag the image up or down</p> : null}
      {locked ? null : (
        <div className={cx("absolute right-3 bottom-3 flex gap-1.5 rounded-sm border border-line bg-canvas/90 p-1", repositioning ? "" : "opacity-0 group-hover/cover:opacity-100 focus-within:opacity-100")}>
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
              <CoverPicker pageId={pageId} onPick={(url) => onChange({ coverUrl: url })} trigger={<Button size="sm" variant="ghost">Change cover</Button>} />
              {gallery ? null : (
                <Button size="sm" variant="ghost" onClick={() => setDraft(cover.position)}>
                  Reposition
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onChange({ coverUrl: null })}>
                Remove
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

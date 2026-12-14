"use client";

/*
 * WS-15 cover, on pages and teamspace headers: an uploaded image or a built-in colour, gradient, pattern or
 * texture (src/lib/page-options.ts). The picker is Notion's: Gallery, Upload and Link tabs, Remove top right.
 * Links are fetched into uploads on the server (coverFromLink), so no cover hotlinks another site.
 * Hover on the cover shows Change cover and Reposition (images: drag up or down, then Save). Locked: cover only.
 * ponytail: no Unsplash tab; it needs an API key and a server proxy. Add it with those.
 */
import { Popover as RP, Tabs } from "radix-ui";
import { useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { COVER_GALLERY, COVER_GROUPS, galleryCover } from "@/lib/page-options";
import { MAX_UPLOAD_BYTES } from "@/lib/files";
import { uploadFile } from "@/lib/upload-client";
import { ICON_IMAGE_TYPES } from "@/lib/teamspace-icon";
import { coverFromLink, setTeamspaceCover } from "@/server/covers";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconUpload } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

export type CoverValue = { url: string | null; position: number };
type CoverPatch = { coverUrl?: string | null; coverPosition?: number };

export const randomGalleryCover = () => `gallery:${COVER_GALLERY[Math.floor(Math.random() * COVER_GALLERY.length)].id}`;

const tabClass = "h-8 border-b-2 border-transparent px-1 text-sm text-ink-2 hover:text-ink data-[state=active]:border-ink data-[state=active]:font-semibold data-[state=active]:text-ink";
const isHeic = (f: File) => /^image\/hei[cf]$/.test(f.type) || /\.hei[cf]$/i.test(f.name);
const Alert = ({ text }: { text: string }) =>
  text ? (
    <p role="alert" className="text-sm text-off-track-ink">
      {text}
    </p>
  ) : null;

/** Gallery, Upload and Link in a popover opened from `trigger`. `pageId` files an upload under the page. */
export function CoverPicker({ pageId, trigger, onPick, onRemove }: { pageId?: string; trigger: ReactNode; onPick: (url: string) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const pick = (url: string) => {
    onPick(url);
    setOpen(false);
  };
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger asChild>{trigger}</RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={6} collisionPadding={12} className="pop-in z-50 w-[460px] max-w-[calc(100vw-24px)] rounded-md border border-line bg-canvas p-3">
          <Tabs.Root defaultValue="gallery">
            <div className="flex items-center justify-between gap-2 border-b border-line">
              <Tabs.List aria-label="Cover source" className="flex gap-3">
                <Tabs.Trigger value="gallery" className={tabClass}>Gallery</Tabs.Trigger>
                <Tabs.Trigger value="upload" className={tabClass}>Upload</Tabs.Trigger>
                <Tabs.Trigger value="link" className={tabClass}>Link</Tabs.Trigger>
              </Tabs.List>
              {onRemove ? (
                <button type="button" onClick={() => (onRemove(), setOpen(false))} className="h-8 text-sm text-ink-3 hover:text-ink">
                  Remove
                </button>
              ) : null}
            </div>
            <Tabs.Content value="gallery" className="flex max-h-[min(380px,60dvh)] flex-col gap-4 overflow-y-auto pt-3 outline-none">
              {COVER_GROUPS.map(({ group, label }) => (
                <section key={group} className="flex flex-col gap-2">
                  <h3 className="text-xs text-ink-3">{label}</h3>
                  <div className="grid grid-cols-4 gap-2">
                    {COVER_GALLERY.filter((c) => c.group === group).map((c) => (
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
        className={cx("flex h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed p-3 text-center text-sm", over ? "border-ink text-ink" : "border-line-strong text-ink-2 hover:text-ink", busy && "pointer-events-none opacity-45")}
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

/** The cover band. `pageId` is optional: teamspace covers have no page. */
export function PageCover({ pageId, cover, locked, onChange }: { pageId?: string; cover: CoverValue; locked: boolean; onChange: (patch: CoverPatch) => void }) {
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
      {gallery ? null : <img src={cover.url} alt="" draggable={false} referrerPolicy="no-referrer" className="size-full object-cover" style={{ objectPosition: `center ${position}%` }} />}
      {repositioning ? <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.6)]">Drag the image up or down</p> : null}
      {locked ? null : (
        <div className={cx("absolute right-3 bottom-3 z-10 flex gap-1.5 rounded-sm border border-line bg-canvas/90 p-1 transition-opacity", repositioning ? "" : "opacity-0 group-hover/cover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100")}>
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
              <CoverPicker pageId={pageId} onPick={(url) => onChange({ coverUrl: url })} onRemove={() => onChange({ coverUrl: null })} trigger={<Button size="sm" variant="ghost">Change cover</Button>} />
              {gallery ? null : (
                <Button size="sm" variant="ghost" onClick={() => setDraft(cover.position)}>
                  Reposition
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** /t/[id]: the teamspace cover above `children` (the header); "Add cover" shows on hover over the header. Saves straight away. */
export function TeamspaceCover({ teamspaceId, url, position, children }: { teamspaceId: string; url: string | null; position: number; children: ReactNode }) {
  const [cover, setCover] = useState<CoverValue>({ url, position });
  const change = async (patch: CoverPatch) => {
    const prev = cover;
    setCover((c) => ({ url: patch.coverUrl !== undefined ? patch.coverUrl : c.url, position: patch.coverUrl !== undefined ? 50 : (patch.coverPosition ?? c.position) }));
    const r = await setTeamspaceCover(teamspaceId, patch);
    if (!r.ok) (setCover(prev), alert(r.error));
  };
  return (
    <div className="group/header flex flex-col gap-3">
      {cover.url ? (
        <div className="overflow-hidden rounded-md">
          <PageCover cover={cover} locked={false} onChange={change} />
        </div>
      ) : (
        <div className="-mb-2 flex h-7 opacity-0 transition-opacity group-hover/header:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => void change({ coverUrl: randomGalleryCover() })}>
            Add cover
          </Button>
        </div>
      )}
      {children}
    </div>
  );
}

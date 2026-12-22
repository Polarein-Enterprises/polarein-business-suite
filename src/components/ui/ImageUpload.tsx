"use client";

/*
 * The one way to add an image in PBS: choose a file, drop one, paste an image (or an image link) while it is open,
 * or paste a link. Then a crop step: drag to move, slider / wheel / pinch zoom 1x-3x. At 1x the image just covers
 * the frame, so no empty edges are possible. "Use this image" uploads the cropped result (512 px square for
 * circle / rounded, 1500x500 for wide) and calls onDone("/api/files/<id>").
 * Links go through coverFromLink (https only, SSRF-guarded fetch into uploads); HEIC goes through the upload route,
 * which converts it to JPEG. Both come back as a stored file that is then cropped like any other.
 */
import { useEffect, useId, useRef, useState, type DragEvent, type PointerEvent as RPointerEvent } from "react";
import { ICON_IMAGE_TYPES } from "@/lib/teamspace-icon";
import { checkUploadSize, uploadFile, uploadLimitMb } from "@/lib/upload-client";
import { coverFromLink } from "@/server/covers";
import { Button } from "./Button";
import { Input } from "./Input";
import { IconUpload } from "./icons";
import { cx } from "./cx";

export type ImageShape = "circle" | "rounded" | "wide";
const SIZES = { circle: { w: 224, h: 224, ow: 512, oh: 512 }, rounded: { w: 224, h: 224, ow: 512, oh: 512 }, wide: { w: 440, h: 147, ow: 1500, oh: 500 } } as const;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const isHeic = (f: File) => /heic|heif/i.test(f.type) || /\.hei[cf]$/i.test(f.name);

function Cropper({ src, shape, onCrop, busy }: { src: string; shape: ImageShape; onCrop: (blob: Blob) => void; busy: boolean }) {
  const { w: W, h: H, ow, oh } = SIZES[shape];
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 }); // image centre offset from frame centre, px
  const stage = useRef<HTMLDivElement>(null);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);

  useEffect(() => {
    const i = new Image();
    i.onload = () => setImg(i);
    i.src = src;
  }, [src]);

  const scaleOf = (z: number) => (img ? Math.max(W / img.naturalWidth, H / img.naturalHeight) * z : 1);
  const fit = (p: { x: number; y: number }, z: number) => {
    if (!img) return p;
    const s = scaleOf(z);
    const mx = (img.naturalWidth * s - W) / 2;
    const my = (img.naturalHeight * s - H) / 2;
    return { x: clamp(p.x, -mx, mx), y: clamp(p.y, -my, my) };
  };
  const setZ = (z: number) => {
    const nz = clamp(z, MIN_ZOOM, MAX_ZOOM);
    setZoom(nz);
    setPos((p) => fit(p, nz));
  };

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) => {
        const nz = clamp(z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), MIN_ZOOM, MAX_ZOOM);
        setPos((p) => fit(p, nz));
        return nz;
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const dist = () => {
    const [a, b] = [...pts.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const down = (e: RPointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size === 2) pinch.current = dist();
  };
  const move = (e: RPointerEvent) => {
    const prev = pts.current.get(e.pointerId);
    if (!prev) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size === 2) {
      const d = dist();
      if (pinch.current) setZ(zoom * (d / pinch.current));
      pinch.current = d;
    } else setPos((p) => fit({ x: p.x + e.clientX - prev.x, y: p.y + e.clientY - prev.y }, zoom));
  };
  const up = (e: RPointerEvent) => {
    pts.current.delete(e.pointerId);
    pinch.current = 0;
  };

  const save = () => {
    if (!img) return;
    const s = scaleOf(zoom);
    const c = document.createElement("canvas");
    c.width = ow;
    c.height = oh;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, img.naturalWidth / 2 - pos.x / s - W / s / 2, img.naturalHeight / 2 - pos.y / s - H / s / 2, W / s, H / s, 0, 0, ow, oh);
    // Wide covers are photos (JPEG); icons keep transparency (PNG).
    c.toBlob((b) => b && onCrop(b), shape === "wide" ? "image/jpeg" : "image/png", 0.9);
  };

  const s = scaleOf(zoom);
  return (
    <div className="flex flex-col items-center gap-3">
      <div
        ref={stage}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="relative max-w-full cursor-grab touch-none select-none overflow-hidden rounded-md bg-field active:cursor-grabbing"
        style={{ width: W, height: H }}
        role="group"
        aria-label="Drag to reposition the image"
        data-crop-stage={shape}
      >
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" draggable={false} className="pointer-events-none absolute max-w-none" style={{ width: img.naturalWidth * s, height: img.naturalHeight * s, left: W / 2 - (img.naturalWidth * s) / 2 + pos.x, top: H / 2 - (img.naturalHeight * s) / 2 + pos.y }} />
        ) : null}
        {shape === "wide" ? null : <div className={cx("pointer-events-none absolute inset-0", shape === "circle" ? "rounded-full" : "rounded-[22%]")} style={{ boxShadow: "0 0 0 999px rgb(0 0 0 / 0.55), inset 0 0 0 1px rgb(255 255 255 / 0.6)" }} />}
      </div>
      <label className="flex w-full items-center gap-2 text-xs text-ink-3">
        Zoom
        <input type="range" min={MIN_ZOOM} max={MAX_ZOOM} step={0.01} value={zoom} onChange={(e) => setZ(Number(e.target.value))} aria-label="Zoom" className="flex-1 accent-(--accent-mark)" />
        <span className="w-8 text-right tabular-nums">{zoom.toFixed(1)}×</span>
      </label>
      <Button variant="primary" size="sm" onClick={save} disabled={!img || busy} className="w-full">
        {busy ? "Uploading…" : "Use this image"}
      </Button>
    </div>
  );
}

export function ImageUpload({ shape, onDone, current, maxBytes, pageId }: { shape: ImageShape; onDone: (url: string) => void; current?: string | null; maxBytes?: number; pageId?: string }) {
  const inputId = useId();
  const [src, setSrc] = useState<string | null>(null); // what the crop step shows
  const [link, setLink] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const objectUrl = useRef<string>(undefined);
  const [limitMb, setLimitMb] = useState(25);
  useEffect(() => {
    if (maxBytes === undefined) void uploadLimitMb().then(setLimitMb);
  }, [maxBytes]);
  const mb = maxBytes === undefined ? limitMb : maxBytes / 1024 / 1024;

  const show = (url: string) => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = url.startsWith("blob:") ? url : undefined;
    setSrc(url);
  };
  useEffect(() => () => void (objectUrl.current && URL.revokeObjectURL(objectUrl.current)), []);

  /** A stored file ("/api/files/<id>") becomes a blob so the canvas can read it. */
  const showStored = async (url: string) => show(URL.createObjectURL(await (await fetch(url)).blob()));

  const choose = async (f: File | undefined) => {
    setError(undefined);
    if (!f) return;
    const heic = isHeic(f);
    if (!ICON_IMAGE_TYPES.includes(f.type) && !heic) return setError("Use a PNG, JPEG, WebP, GIF or HEIC image. SVG can't be used.");
    // A picker with its own cap (icons, photos) keeps it; otherwise the organisation's upload limit applies.
    if (maxBytes !== undefined && f.size > maxBytes) return setError(`Images can be up to ${maxBytes / 1024 / 1024} MB.`);
    if (maxBytes === undefined) {
      try {
        await checkUploadSize(f.size, true);
      } catch (e) {
        return setError((e as Error).message);
      }
    }
    if (!heic) return show(URL.createObjectURL(f));
    setBusy(true); // the browser can't decode HEIC: the upload route converts it to JPEG
    try {
      await showStored(await uploadFile(f, pageId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that image.");
    } finally {
      setBusy(false);
    }
  };
  const fromLink = async (raw: string) => {
    setError(undefined);
    const l = raw.trim();
    if (!/^https:\/\//i.test(l)) return setError("Paste an https image link.");
    setBusy(true);
    try {
      const r = await coverFromLink(l, pageId ?? null);
      if (r.ok) await showStored(r.data);
      else setError(r.error);
    } catch {
      setError("Couldn't fetch that image. Check the link.");
    } finally {
      setBusy(false);
    }
  };
  const upload = async (blob: Blob) => {
    setBusy(true);
    try {
      onDone(await uploadFile(new File([blob], blob.type === "image/jpeg" ? "image.jpg" : "image.png", { type: blob.type }), pageId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't upload the image.");
    } finally {
      setBusy(false);
    }
  };

  // Paste works anywhere while this is open: an image from the clipboard, or an image link as text.
  useEffect(() => {
    if (src) return;
    const paste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (file) return e.preventDefault(), void choose(file);
      const text = e.clipboardData?.getData("text")?.trim();
      if (text && /^https:\/\//i.test(text) && !(e.target instanceof HTMLInputElement)) (e.preventDefault(), setLink(text), void fromLink(text));
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void choose(e.dataTransfer.files[0]);
  };

  if (src)
    return (
      <div className="flex flex-col gap-3">
        <Cropper src={src} shape={shape} onCrop={upload} busy={busy} />
        <Button variant="ghost" size="sm" onClick={() => (setSrc(null), setError(undefined))} disabled={busy}>
          Choose a different image
        </Button>
        {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      </div>
    );
  const thumb = cx("size-14 shrink-0", shape === "circle" ? "rounded-full" : "rounded-lg");
  return (
    <div className="flex flex-col gap-3">
      <label
        htmlFor={inputId}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cx("flex cursor-pointer items-center gap-3 rounded-md border border-dashed p-3 text-sm transition-colors", over ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-field text-ink-2 hover:bg-hover hover:text-ink", busy && "pointer-events-none opacity-45")}
      >
        {current ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={current} alt="Current image" className={cx(thumb, "object-cover")} />
        ) : (
          <span className={cx(thumb, "grid place-items-center border border-line bg-surface text-ink-3")}>
            <IconUpload size={18} />
          </span>
        )}
        <span className="flex flex-col gap-0.5">
          <span>{busy ? "Working…" : "Choose, drop or paste an image"}</span>
          <span className="text-xs text-ink-3">PNG, JPEG, WebP, GIF or HEIC, up to {mb} MB. You can crop and zoom next.</span>
        </span>
      </label>
      <input id={inputId} type="file" accept={[...ICON_IMAGE_TYPES, "image/heic", "image/heif", ".heic", ".heif"].join(",")} className="sr-only" onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
      <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void fromLink(link))}>
        <Input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste link: https://…" aria-label="Image link" className="flex-1" />
        <Button type="submit" size="sm" disabled={busy || !link.trim()}>
          {busy ? "Fetching…" : "Add"}
        </Button>
      </form>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </div>
  );
}

"use client";

/*
 * Video previews and play options for the page editor (WS-14 embeds, WS-6 uploads).
 * - YouTube, Vimeo and Loom embeds are "lite": a thumbnail (through /api/thumb) with a play button, title and length;
 *   the iframe loads only on click and then autoplays. Title, thumbnail and length come from /api/oembed once and are
 *   stored in the block's props, so every co-editor and the public page see them.
 * - Uploaded videos replace BlockNote's video block: the first editor to see one without a poster grabs a frame
 *   (about 1 s in, or 10% for short clips), uploads it as JPEG and stores posterUrl and duration.
 * - Play options (gear, editors only) live in block props and apply for everyone. No autoplay with
 *   prefers-reduced-motion or Save-Data.
 */
import { createVideoBlockConfig, videoParse, type BlockNoteEditor } from "@blocknote/core";
import { createReactBlockSpec, FileBlockWrapper } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Popover } from "@/components/ui/Popover";
import { IconFullscreen, IconGear, IconPip, IconPlay } from "@/components/ui/icons";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { formatTime, isAllowedEmbedSrc, parseTime, playerSrc, thumbSrc, videoRef, youtubeThumb, type VideoRef } from "@/lib/embeds";
import { safeHref, safeMediaUrl } from "@/lib/safe-url";
import { errorText } from "@/lib/refusal";

/** Play options, shared by the embed block and the video block. */
export const playProps = {
  autoplay: { default: false },
  loop: { default: false },
  start: { default: 0 },
  controls: { default: true },
  speed: { default: 1 },
  size: { default: "full", values: ["s", "m", "l", "full"] },
  align: { default: "left", values: ["left", "center", "right"] },
  caption: { default: "" },
} as const;

type Size = (typeof playProps.size.values)[number];
type Align = (typeof playProps.align.values)[number];
type PlayOpts = { autoplay: boolean; loop: boolean; start: number; controls: boolean; speed: number; size: Size; align: Align; caption: string };
type Editor = BlockNoteEditor<any, any, any>;
type SetProps = (props: Record<string, string | number | boolean>) => void;

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const autoplayAllowed = () =>
  !matchMedia("(prefers-reduced-motion: reduce)").matches && !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

/** Calls onView once the element is half on screen, if `on`. */
function useOnView(ref: RefObject<HTMLElement | null>, on: boolean, onView: () => void) {
  const cb = useRef(onView);
  cb.current = onView;
  useEffect(() => {
    if (!on || !ref.current || !autoplayAllowed()) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && (io.disconnect(), cb.current()), { threshold: 0.5 });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [on, ref]);
}

/** Uploads an image through the editor's uploadFile (the page's /api/files) and returns its URL. */
/** `t` is "editor.video". */
async function uploadImage(editor: Editor, blockId: string, file: Blob, name: string, t: ReturnType<typeof useTranslations>) {
  if (!editor.uploadFile) throw new Error(t("unavailable"));
  const r = await editor.uploadFile(new File([file], name, { type: file.type }), blockId);
  if (typeof r !== "string") throw new Error(t("uploadFailed"));
  return r;
}

const frameToJpeg = (v: HTMLVideoElement) =>
  new Promise<Blob>((resolve, reject) => {
    const scale = Math.min(1, 1280 / (v.videoWidth || 1280));
    const c = document.createElement("canvas");
    c.width = Math.round((v.videoWidth || 1280) * scale);
    c.height = Math.round((v.videoHeight || 720) * scale);
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("No frame"))), "image/jpeg", 0.82); // throws on a cross-origin (tainted) video
  });

const once = (el: HTMLMediaElement, ev: string) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Timed out")), 15000);
    el.addEventListener(ev, () => (clearTimeout(t), resolve()), { once: true });
    el.addEventListener("error", () => (clearTimeout(t), reject(new Error("Can't read video"))), { once: true });
  });

/** A poster frame and the length of a video, read in a hidden <video>. blob is null if the frame can't be read. */
async function grabPoster(src: string): Promise<{ blob: Blob | null; duration: number }> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = src;
  try {
    await once(v, "loadedmetadata");
    if (!Number.isFinite(v.duration)) {
      // MediaRecorder WebM has no length in its header until the browser has seen the end.
      v.currentTime = 1e9;
      await once(v, "seeked");
    }
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    v.currentTime = duration ? Math.min(1, duration * 0.1) : 0;
    await once(v, "seeked");
    return { blob: await frameToJpeg(v).catch(() => null), duration };
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

/** Blocks this tab is already making a poster for (or failed to): one try per block per tab. */
const posterJobs = new Set<string>();

/* Shared pieces ------------------------------------------------------------------------------------------------- */

function Poster({ src, title, duration, onPlay }: { src: string; title: string; duration: number; onPlay: () => void }) {
  const t = useTranslations("editor.video");
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => (setBroken(false), setLoaded(false)), [src]);
  return (
    <button type="button" className="pbs-video-poster" onClick={onPlay} aria-label={title ? t("playTitle", { title }) : t("play")}>
      {/* The stage keeps its 16:9 box; a skeleton fills it until the thumbnail paints over it. */}
      {src && !broken && !loaded ? (
        <SkeletonGroup label={t("loadingThumb")} className="absolute inset-0">
          <Skeleton className="size-full rounded-none" />
        </SkeletonGroup>
      ) : null}
      {src && !broken ? <img src={src} alt="" draggable={false} onLoad={() => setLoaded(true)} onError={() => setBroken(true)} /> : null}
      <span className="pbs-video-play" aria-hidden>
        <IconPlay size={28} />
      </span>
      {title ? <span className="pbs-video-title">{title}</span> : null}
      {duration > 0 ? <span className="pbs-video-duration num">{formatTime(duration)}</span> : null}
    </button>
  );
}

const row = "flex items-center justify-between gap-3 text-sm text-ink-2";
const field = "h-7 rounded-sm border border-line-input bg-field px-2 text-sm text-ink transition-[border-color,box-shadow] focus-visible:border-accent focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-(--accent-ring)";

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className={row} role="radiogroup" aria-label={label}>
      <span>{label}</span>
      <span className="flex gap-1">
        {options.map(([v, l]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={`h-7 min-w-8 rounded-sm px-2 text-sm font-medium transition-colors ${value === v ? "bg-active text-ink" : "text-ink-3 hover:bg-hover hover:text-ink"}`}
          >
            {l}
          </button>
        ))}
      </span>
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={`${row} cursor-pointer`}>
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-(--color-accent)" />
    </label>
  );
}

/** The gear menu: every option writes straight to the block's props. */
function PlayOptions({ opts, set, onThumb, onFrame }: { opts: PlayOpts; set: SetProps; onThumb: (f: File) => Promise<void>; onFrame?: () => Promise<void> }) {
  const t = useTranslations("editor.video");
  const [start, setStart] = useState(opts.start ? formatTime(opts.start) : "");
  const [caption, setCaption] = useState(opts.caption);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setStart(opts.start ? formatTime(opts.start) : ""), [opts.start]);
  useEffect(() => setCaption(opts.caption), [opts.caption]);
  const commitStart = () => {
    const s = start.trim() ? parseTime(start) : 0;
    if (s === null) return setError(t("startFormat"));
    setError(null);
    if (s !== opts.start) set({ start: s });
  };
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(errorText(e, t("failed")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover
      align="end"
      className="flex w-72 flex-col gap-3 p-3"
      trigger={
        <button type="button" className="pbs-video-tool" aria-label={t("options")}>
          <IconGear size={16} />
        </button>
      }
    >
      <p className="text-base font-medium text-ink">{t("options")}</p>
      <Toggle label={t("autoplay")} checked={opts.autoplay} onChange={(v) => set({ autoplay: v })} />
      <Toggle label={t("loop")} checked={opts.loop} onChange={(v) => set({ loop: v })} />
      <Toggle label={t("controls")} checked={opts.controls} onChange={(v) => set({ controls: v })} />
      <label className={row}>
        <span>{t("startAt")}</span>
        <input value={start} onChange={(e) => setStart(e.target.value)} onBlur={commitStart} onKeyDown={(e) => e.key === "Enter" && commitStart()} placeholder="0:00" inputMode="numeric" aria-label={t("startAtField")} className={`${field} num w-20 text-right`} />
      </label>
      <label className={row}>
        <span>{t("speed")}</span>
        <select value={opts.speed} onChange={(e) => set({ speed: Number(e.target.value) })} className={`${field} num w-20`}>
          {SPEEDS.map((s) => (
            <option key={s} value={s} className="bg-overlay">
              {s}×
            </option>
          ))}
        </select>
      </label>
      <Choice label={t("width")} value={opts.size} options={[["s", "S"], ["m", "M"], ["l", "L"], ["full", t("full")]]} onChange={(v) => set({ size: v })} />
      <Choice label={t("align")} value={opts.align} options={[["left", t("left")], ["center", t("centre")], ["right", t("right")]]} onChange={(v) => set({ align: v })} />
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        <span>{t("caption")}</span>
        <input value={caption} onChange={(e) => setCaption(e.target.value)} onBlur={() => caption !== opts.caption && set({ caption: caption.slice(0, 500) })} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} placeholder={t("addCaption")} className={field} />
      </label>
      <div className="flex flex-col gap-1 border-t border-line pt-3">
        {onFrame ? (
          <button type="button" disabled={busy} onClick={() => run(onFrame)} className="h-8 rounded-sm px-2 text-left text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50">
            {t("setPoster")}
          </button>
        ) : null}
        <label className={`flex h-8 cursor-pointer items-center rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink ${busy ? "pointer-events-none opacity-50" : ""}`}>
          {t("replaceThumb")}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void run(() => onThumb(f));
            }}
          />
        </label>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </Popover>
  );
}

/** Sized, aligned figure with the stage (poster or player), the tools on top, caption and source link below. */
function Frame({ opts, stageRef, tools, children, footer }: { opts: PlayOpts; stageRef?: RefObject<HTMLDivElement | null>; tools: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <figure className="pbs-video" data-size={opts.size} data-align={opts.align} contentEditable={false}>
      <div ref={stageRef} className="pbs-video-stage" tabIndex={-1}>
        {children}
        <div className="pbs-video-tools">{tools}</div>
      </div>
      {opts.caption ? <figcaption>{opts.caption}</figcaption> : null}
      {footer}
    </figure>
  );
}

const optsOf = (p: Record<string, any>): PlayOpts => ({
  autoplay: !!p.autoplay,
  loop: !!p.loop,
  start: Number(p.start) || 0,
  controls: p.controls !== false,
  speed: SPEEDS.includes(Number(p.speed)) ? Number(p.speed) : 1,
  size: playProps.size.values.includes(p.size) ? p.size : "full",
  align: playProps.align.values.includes(p.align) ? p.align : "left",
  caption: String(p.caption ?? ""),
});

/* Embeds: YouTube, Vimeo, Loom ---------------------------------------------------------------------------------- */

const PLAYER_ORIGIN: Partial<Record<VideoRef["provider"], string>> = { YouTube: "https://www.youtube-nocookie.com", Vimeo: "https://player.vimeo.com" };

/** Default speed through the players' postMessage APIs (Loom has none). ponytail: fire-and-retry, no handshake reply. */
function applySpeed(iframe: HTMLIFrameElement, provider: VideoRef["provider"], speed: number) {
  const origin = PLAYER_ORIGIN[provider];
  if (speed === 1 || !origin) return;
  const send = () => {
    const w = iframe.contentWindow;
    if (!w) return;
    if (provider === "YouTube") {
      w.postMessage(JSON.stringify({ event: "listening" }), origin);
      w.postMessage(JSON.stringify({ event: "command", func: "setPlaybackRate", args: [speed] }), origin);
    } else w.postMessage(JSON.stringify({ method: "setPlaybackRate", value: speed }), origin);
  };
  for (const t of [0, 800, 2000, 4000]) setTimeout(send, t);
}

type Meta = { title: string; thumb: string; duration: number };

/** Title, thumbnail and length for a video link: the block's stored props, else /api/oembed (and stored, for editors). */
export function useVideoMeta(url: string, stored: Partial<Meta>, store?: (m: Meta) => void): Meta {
  const ref = videoRef(url);
  const [meta, setMeta] = useState<Meta | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;
  const missing = !stored.thumb || !stored.title;
  useEffect(() => {
    if (!missing || !ref) return;
    let live = true;
    fetch(`/api/oembed?url=${encodeURIComponent(url)}`)
      .then((r) => r.json())
      .then((d: Partial<Meta>) => {
        if (!live || (!d.thumb && !d.title)) return;
        const m = { title: stored.title || d.title || "", thumb: stored.thumb || d.thumb || "", duration: stored.duration || d.duration || 0 };
        setMeta(m);
        storeRef.current?.(m);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, missing]);
  return {
    title: stored.title || meta?.title || "",
    thumb: stored.thumb || meta?.thumb || (ref?.provider === "YouTube" ? youtubeThumb(ref.id) : ""),
    duration: stored.duration || meta?.duration || 0,
  };
}

export function VideoEmbed({ block, editor }: { block: { id: string; props: Record<string, any> }; editor: Editor }) {
  const t = useTranslations("editor.video");
  const p = block.props;
  const url = String(p.url);
  const ref = videoRef(url)!;
  const opts = optsOf(p);
  const editable = editor.isEditable;
  const set: SetProps = (props) => {
    try {
      editor.updateBlock(block.id, { props });
    } catch {} // the block was deleted meanwhile
  };
  const meta = useVideoMeta(url, p, editable ? (m) => set(m) : undefined);
  const [playing, setPlaying] = useState<false | "click" | "auto">(false);
  const stage = useRef<HTMLDivElement>(null);
  useOnView(stage, opts.autoplay && !playing, () => setPlaying("auto"));

  const src = playerSrc(ref, { autoplay: true, muted: playing === "auto", loop: opts.loop, controls: opts.controls, start: opts.start });
  if (!isAllowedEmbedSrc(src)) return null;
  return (
    <Frame
      opts={opts}
      stageRef={stage}
      tools={editable ? <PlayOptions opts={opts} set={set} onThumb={async (f) => set({ thumb: await uploadImage(editor, block.id, f, f.name, t) })} /> : null}
      footer={
        <a href={url} target="_blank" rel="noopener noreferrer" className="pbs-embed-source">
          {t("openOriginal", { provider: ref.provider })}
        </a>
      }
    >
      {playing ? (
        <iframe
          src={src}
          title={meta.title || t("providerVideo", { provider: ref.provider })}
          // 7.1.14: same sandbox and permissions as every other embed; the src is checked against EMBED_HOSTS above.
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation allow-forms"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={(e) => {
            applySpeed(e.currentTarget, ref.provider, opts.speed);
            if (playing === "click") e.currentTarget.focus(); // keyboard goes to the player (space, k, arrows)
          }}
        />
      ) : (
        <Poster src={thumbSrc(meta.thumb)} title={meta.title} duration={meta.duration} onPlay={() => setPlaying("click")} />
      )}
    </Frame>
  );
}

/* Uploaded videos: BlockNote's video block with a poster, length and play options -------------------------------- */

function UploadedVideo({ block, editor }: { block: { id: string; props: Record<string, any> }; editor: Editor }) {
  const t = useTranslations("editor.video");
  const p = block.props;
  const opts = optsOf(p);
  const editable = editor.isEditable;
  const set: SetProps = (props) => {
    try {
      editor.updateBlock(block.id, { props });
    } catch {}
  };
  const [playing, setPlaying] = useState<false | "click" | "auto">(false);
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  useOnView(stage, opts.autoplay && !playing, () => setPlaying("auto"));

  // No poster yet (just uploaded, or from before posters): the first editor to see it makes one.
  useEffect(() => {
    if (!editable || !p.url || p.posterUrl || posterJobs.has(block.id)) return;
    posterJobs.add(block.id);
    void grabPoster(String(p.url))
      .then(async ({ blob, duration }) => {
        const props: Record<string, string | number> = {};
        if (duration) props.duration = Math.round(duration);
        if (blob) props.posterUrl = await uploadImage(editor, block.id, blob, "poster.jpg", t);
        if (Object.keys(props).length) set(props);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable, p.url, p.posterUrl, block.id]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = opts.speed;
  }, [opts.speed, playing]);

  // Space or k plays and pauses, arrows seek 5 s. A native listener, so ProseMirror (an ancestor) never sees the key.
  useEffect(() => {
    const el = stage.current;
    if (!el || !playing) return;
    const onKey = (e: KeyboardEvent) => {
      const v = video.current;
      if (!v || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === " " || e.key === "k") v.paused ? void v.play() : v.pause();
      else if (e.key === "ArrowLeft") v.currentTime = Math.max(0, v.currentTime - 5);
      else if (e.key === "ArrowRight") v.currentTime = Math.min(v.duration || Infinity, v.currentTime + 5);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [playing]);

  const poster = thumbSrc(String(p.posterUrl ?? ""));
  const pip = typeof document !== "undefined" && document.pictureInPictureEnabled;
  return (
    <Frame
      opts={opts}
      stageRef={stage}
      tools={
        <>
          {playing && pip ? (
            <button type="button" className="pbs-video-tool" aria-label={t("pip")} onClick={() => void video.current?.requestPictureInPicture().catch(() => {})}>
              <IconPip size={16} />
            </button>
          ) : null}
          {playing ? (
            <button type="button" className="pbs-video-tool" aria-label={t("fullscreen")} onClick={() => void video.current?.requestFullscreen().catch(() => {})}>
              <IconFullscreen size={16} />
            </button>
          ) : null}
          {editable ? (
            <PlayOptions
              opts={opts}
              set={set}
              onThumb={async (f) => set({ posterUrl: await uploadImage(editor, block.id, f, f.name, t) })}
              onFrame={async () => {
                const v = video.current;
                if (!v || v.readyState < 2) throw new Error(t("playFirst"));
                set({ posterUrl: await uploadImage(editor, block.id, await frameToJpeg(v), "poster.jpg", t) });
              }}
            />
          ) : null}
        </>
      }
    >
      {playing ? (
        <video
          ref={(v) => {
            video.current = v;
            if (v) v.muted = playing === "auto"; // before autoplay starts, or the browser blocks it
          }}
          src={safeMediaUrl(p.url)}
          poster={poster || undefined}
          autoPlay
          playsInline
          loop={opts.loop}
          controls={opts.controls}
          preload="auto"
          onClick={opts.controls ? undefined : (e) => (e.currentTarget.paused ? void e.currentTarget.play() : e.currentTarget.pause())}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (opts.start && opts.start < v.duration) v.currentTime = opts.start;
            v.playbackRate = opts.speed;
            stage.current?.focus({ preventScroll: true });
          }}
        />
      ) : (
        <Poster src={poster} title="" duration={Number(p.duration) || 0} onPlay={() => setPlaying("click")} />
      )}
    </Frame>
  );
}

const baseVideo = createVideoBlockConfig({});

/** Replaces BlockNote's video block (same type and props, so existing blocks keep working) with poster and play options. */
export const videoBlock = createReactBlockSpec(
  { ...baseVideo, propSchema: { ...baseVideo.propSchema, ...playProps, posterUrl: { default: "" }, duration: { default: 0 }, title: { default: "" }, thumb: { default: "" } } },
  {
    meta: { fileBlockAccept: ["video/*"] },
    parse: videoParse({}),
    runsBefore: ["file"],
    render: (props) =>
      // A YouTube/Vimeo/Loom link pasted into the video block ("Embed link") gets the lite player with its thumbnail;
      // UploadedVideo can't grab a frame from a third-party page, so it showed a black box.
      props.block.props.url && videoRef(String(props.block.props.url)) ? (
        <VideoEmbed block={props.block} editor={props.editor as Editor} />
      ) : props.block.props.url ? (
        <UploadedVideo block={props.block} editor={props.editor as Editor} />
      ) : (
        // Empty or uploading: BlockNote's own "Add video" button and upload spinner.
        <FileBlockWrapper {...(props as any)} buttonIcon={<IconPlay size={20} />} />
      ),
    toExternalHTML: ({ block }) =>
      block.props.url ? (
        <figure>
          <a href={safeHref(block.props.url)}>{block.props.posterUrl ? <img src={block.props.posterUrl} alt={block.props.name || "Video"} /> : block.props.name || block.props.url}</a>
          {block.props.caption ? <figcaption>{block.props.caption}</figcaption> : null}
        </figure>
      ) : (
        <p>Add video</p>
      ),
  },
);

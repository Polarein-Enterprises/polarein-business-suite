"use client";

/*
 * WS-18 proofing. Click the media to drop a numbered pin (images: anywhere; video and PDF: after "Add pin",
 * so their own controls keep working). Each pin has a thread with resolve/reopen. Versions are uploads
 * of the same asset, each with its own pins; Compare shows two side by side with one zoom and synced scroll.
 * ponytail: PDFs render in the browser's own viewer (<embed>), so a pin is on the page as the viewer fits
 * it (page level), not on the PDF's own coordinates. Swap in pdf.js (Apache-2.0, ~1 MB worker) for exact
 * placement when that matters.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime } from "@/lib/format";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { addPin, addProofComment, addProofVersion, setPinResolved } from "@/server/proof-actions";
import type { Proof } from "@/server/proof";
import { formatTime, pinVisibleAt, toBasisPoints } from "@/lib/proof";
import { uploadFile } from "@/lib/upload-client";
import { Button } from "@/components/ui/Button";
import { fieldClass, selectClass as sharedSelect } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { errorText } from "@/lib/refusal";

type Version = Proof["versions"][number];
type Pin = Version["pins"][number];
type Spot = { x: number; y: number; timeMs: number | null; page: number | null };

const ZOOMS = [0.5, 0.75, 1, 1.5, 2, 3];
const selectClass = cx(sharedSelect, "min-[768px]:w-auto");
/** These dates show in the browser's own zone. */
const zone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A comment's date and time, the person's way. */
function useDay() {
  const loc = useUserLocale();
  return (iso: string) => formatDateTime(iso, loc, { locale: "en-IN", timeZone: zone() });
}
const where = (t: ReturnType<typeof useTranslations<"workspaceTools.proof">>, p: { timeMs: number | null; page: number | null }) => (p.timeMs !== null ? t("atTime", { time: formatTime(p.timeMs) }) : p.page !== null ? t("atPage", { page: p.page }) : "");

export function ProofView({ proof }: { proof: Proof }) {
  const t = useTranslations("workspaceTools.proof");
  const day = useDay();
  const router = useRouter();
  const { asset, versions } = proof;
  const latest = versions[versions.length - 1];
  const [versionId, setVersionId] = useState(latest.id);
  const [compare, setCompare] = useState<[string, string] | null>(null);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const [activePin, setActivePin] = useState<string | null>(null);
  const [draft, setDraft] = useState<Spot | null>(null);
  const [placing, setPlacing] = useState(false);
  const [showResolved, setShowResolved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const upload = useRef<HTMLInputElement>(null);

  // A version just uploaded: show it.
  const seen = useRef(versions.length);
  useEffect(() => {
    if (versions.length > seen.current) setVersionId(versions[versions.length - 1].id);
    seen.current = versions.length;
  }, [versions]);

  const version = versions.find((v) => v.id === versionId) ?? latest;
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      else after?.();
    });

  function pickVersion(id: string) {
    setVersionId(id);
    setActivePin(null);
    setDraft(null);
    setPlacing(false);
  }

  async function addVersion(file: File) {
    setError(null);
    try {
      const url = await uploadFile(file, asset.pageId ?? undefined);
      act(() => addProofVersion(asset.id, url), () => router.refresh());
    } catch (e) {
      setError(errorText(e, t("uploadFailed")));
    }
  }

  const zoomControls = (
    <div className="flex items-center gap-1" role="group" aria-label={t("zoom")}>
      <Button size="sm" variant="ghost" aria-label={t("zoomOut")} disabled={zoom === ZOOMS[0]} onClick={() => setZoom(ZOOMS[Math.max(0, ZOOMS.indexOf(zoom) - 1)])}>
        −
      </Button>
      <button type="button" className="num w-12 text-center text-sm text-ink-2" onClick={() => setZoom(1)} title={t("resetZoom")}>
        {Math.round(zoom * 100)}%
      </button>
      <Button size="sm" variant="ghost" aria-label={t("zoomIn")} disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + 1)])}>
        +
      </Button>
    </div>
  );
  const pageControls =
    version.kind === "pdf" || (compare && versions.some((v) => compare.includes(v.id) && v.kind === "pdf")) ? (
      <label className="flex items-center gap-1.5 text-sm text-ink-2">
        {t("page")}
        <input type="number" min={1} value={page} onChange={(e) => setPage(Math.max(1, Number(e.target.value) || 1))} className={cx(fieldClass, "border-line-input num h-8 max-w-16 px-2 text-sm")} />
      </label>
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col">
          {asset.pageId ? (
            <Link href={`/p/${asset.pageId}`} className="w-fit rounded-xs text-sm text-ink-3 transition-colors hover:text-ink">
              {t("back")}
            </Link>
          ) : null}
          <h1 className="truncate text-title font-semibold">{asset.title}</h1>
        </div>
        {!compare ? (
          <select aria-label={t("version")} value={version.id} onChange={(e) => pickVersion(e.target.value)} className={selectClass}>
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.number} · {day(v.createdAt)}
              </option>
            ))}
          </select>
        ) : null}
        <Button size="sm" disabled={pending} onClick={() => upload.current?.click()}>
          {t("upload")}
        </Button>
        <input
          ref={upload}
          type="file"
          accept="image/*,application/pdf,video/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void addVersion(f);
          }}
        />
        <Button
          size="sm"
          variant={compare ? "primary" : "secondary"}
          disabled={versions.length < 2}
          aria-pressed={Boolean(compare)}
          onClick={() => setCompare(compare ? null : [versions[versions.length - 2].id, latest.id])}
        >
          {t("compare")}
        </Button>
      </header>

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {compare ? (
        <Compare versions={versions} ids={compare} onChange={setCompare} zoom={zoom} page={page} toolbar={<>{zoomControls}{pageControls}</>} />
      ) : (
        <div className="flex flex-col gap-4 min-[1024px]:flex-row">
          <section className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              {version.kind === "image" ? (
                <p className="text-sm text-ink-3">{t("clickToPin")}</p>
              ) : (
                <Button size="sm" variant={placing ? "primary" : "secondary"} aria-pressed={placing} onClick={() => setPlacing(!placing)}>
                  {placing ? t("clickWhere") : t("addPin")}
                </Button>
              )}
              <span className="flex-1" />
              {pageControls}
              {zoomControls}
            </div>
            <div className="max-h-[75vh] overflow-auto rounded-md border border-line bg-surface">
              <Stage
                version={version}
                zoom={zoom}
                page={page}
                pins={version.pins.filter((p) => showResolved || !p.resolved || p.id === activePin)}
                activePin={activePin}
                draft={draft}
                placing={placing}
                onPlace={(spot) => {
                  setDraft(spot);
                  setActivePin(null);
                  setPlacing(false);
                }}
                onPin={(id) => {
                  setActivePin(id);
                  setDraft(null);
                }}
              />
            </div>
          </section>
          <Threads
            version={version}
            draft={draft}
            activePin={activePin}
            showResolved={showResolved}
            pending={pending}
            onShowResolved={setShowResolved}
            onSelect={(id) => {
              setActivePin(id);
              const pin = version.pins.find((p) => p.id === id);
              if (pin?.page) setPage(pin.page);
            }}
            onCancelDraft={() => setDraft(null)}
            onPost={(text) => draft && act(() => addPin(version.id, { ...draft, body: text }), () => setDraft(null))}
            onReply={(pinId, text) => act(() => addProofComment(pinId, text))}
            onResolve={(pinId, resolved) => act(() => setPinResolved(pinId, resolved))}
          />
        </div>
      )}
    </div>
  );
}

/** The media at a zoom, with its pins over it. onPlace: a click on the media (when placing is allowed). */
function Stage({
  version,
  zoom,
  page,
  pins,
  activePin = null,
  draft = null,
  placing = false,
  onPlace,
  onPin,
}: {
  version: Version;
  zoom: number;
  page: number;
  pins: Pin[];
  activePin?: string | null;
  draft?: Spot | null;
  placing?: boolean;
  onPlace?: (s: Spot) => void;
  onPin?: (id: string) => void;
}) {
  const t = useTranslations("workspaceTools.proof");
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);

  // Opening a video pin's thread jumps to its moment.
  useEffect(() => {
    const p = pins.find((x) => x.id === activePin);
    if (p?.timeMs != null && video.current) {
      video.current.pause();
      video.current.currentTime = p.timeMs / 1000;
    }
  }, [activePin]); // only when the selection changes, not when pins refresh

  const capture = Boolean(onPlace) && (version.kind === "image" || placing);
  const shown = pins.filter((p) => (version.kind !== "pdf" || p.page === page) && (version.kind !== "video" || p.id === activePin || pinVisibleAt(p.timeMs, now)));

  function place(e: React.MouseEvent) {
    const r = box.current!.getBoundingClientRect();
    const v = video.current;
    v?.pause();
    onPlace!({ x: toBasisPoints(e.clientX - r.left, r.width), y: toBasisPoints(e.clientY - r.top, r.height), timeMs: v ? Math.round(v.currentTime * 1000) : null, page: version.kind === "pdf" ? page : null });
  }

  return (
    <div ref={box} className="relative" style={{ width: `${zoom * 100}%` }}>
      {version.kind === "image" ? (
        <img src={version.url} alt={version.name} draggable={false} className="block w-full select-none" />
      ) : version.kind === "video" ? (
        <video ref={video} src={version.url} controls preload="metadata" className="block w-full" onTimeUpdate={(e) => setNow(e.currentTarget.currentTime * 1000)} />
      ) : (
        <embed key={page} src={`${version.url}#page=${page}&view=Fit&toolbar=0`} type="application/pdf" className="block aspect-[1/1.4142] w-full" />
      )}
      {capture ? <div className={cx("absolute inset-0 cursor-crosshair", placing && "outline-2 -outline-offset-2 outline-(--accent-mark) outline")} onClick={place} aria-hidden /> : null}
      {shown.map((p) => (
        <button
          key={p.id}
          type="button"
          aria-label={t("pin", { number: p.number, suffix: p.resolved ? t("resolvedSuffix") : "" })}
          aria-pressed={p.id === activePin}
          onClick={() => onPin?.(p.id)}
          style={{ left: `${p.x / 100}%`, top: `${p.y / 100}%` }}
          className={cx(
            "num absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border text-xs font-semibold shadow-sm",
            p.id === activePin ? "border-transparent bg-accent text-accent-ink" : "border-line-strong bg-overlay text-ink hover:bg-surface-raised",
            p.resolved && "opacity-50",
          )}
        >
          {p.number}
        </button>
      ))}
      {draft ? (
        <span
          aria-hidden
          style={{ left: `${draft.x / 100}%`, top: `${draft.y / 100}%` }}
          className="absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-dashed border-accent bg-overlay text-sm text-accent-text shadow-sm"
        >
          +
        </span>
      ) : null}
    </div>
  );
}

function Threads({
  version,
  draft,
  activePin,
  showResolved,
  pending,
  onShowResolved,
  onSelect,
  onCancelDraft,
  onPost,
  onReply,
  onResolve,
}: {
  version: Version;
  draft: Spot | null;
  activePin: string | null;
  showResolved: boolean;
  pending: boolean;
  onShowResolved: (v: boolean) => void;
  onSelect: (id: string) => void;
  onCancelDraft: () => void;
  onPost: (text: string) => void;
  onReply: (pinId: string, text: string) => void;
  onResolve: (pinId: string, resolved: boolean) => void;
}) {
  const t = useTranslations("workspaceTools.proof");
  const day = useDay();
  const pins = version.pins.filter((p) => showResolved || !p.resolved);
  const open = version.pins.filter((p) => !p.resolved).length;
  return (
    <aside aria-label={t("comments")} className="flex w-full flex-col gap-3 min-[1024px]:w-80 min-[1024px]:shrink-0">
      <div className="flex items-center justify-between border-b border-line pb-2">
        <h2 className="text-md font-semibold">
          {t("comments")} <span className="num text-sm font-normal text-ink-3">{t("openCount", { count: open })}</span>
        </h2>
        <label className="flex items-center gap-1.5 text-sm text-ink-2">
          <input type="checkbox" className="accent-accent" checked={showResolved} onChange={(e) => onShowResolved(e.target.checked)} />
          {t("showResolved")}
        </label>
      </div>
      {draft ? (
        <Composer
          key={`${draft.x}:${draft.y}`}
          label={t("newPin", { where: where(t, draft) })}
          placeholder={t("prompt")}
          pending={pending}
          autoFocus
          onSubmit={onPost}
          onCancel={onCancelDraft}
        />
      ) : null}
      {!pins.length && !draft ? <p className="text-sm text-ink-3">{t("noComments", { number: version.number })}</p> : null}
      <ol className="flex flex-col">
        {pins.map((p) => {
          const active = p.id === activePin;
          return (
            <li key={p.id} className={cx("flex flex-col gap-2 border-b border-line py-3", p.resolved && "opacity-60")}>
              <button type="button" onClick={() => onSelect(p.id)} aria-expanded={active} className="-mx-1.5 flex items-baseline gap-2 rounded-sm px-1.5 py-1 text-left transition-colors hover:bg-hover">
                <span className={cx("num flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold", active ? "border-transparent bg-accent text-accent-ink" : "border-line-strong text-ink-2")}>{p.number}</span>
                <span className="min-w-0 flex-1 text-base text-ink">{p.comments[0]?.body}</span>
              </button>
              <p className="num pl-8 text-sm text-ink-3">
                {p.comments[0]?.author} · {p.comments[0] ? day(p.comments[0].createdAt) : ""}
                {where(t, p)}
                {p.resolved ? t("resolvedTag") : ""}
              </p>
              {active ? (
                <div className="flex flex-col gap-2 pl-8">
                  {p.comments.slice(1).map((c) => (
                    <div key={c.id} className="flex flex-col">
                      <p className="whitespace-pre-wrap text-base text-ink">{c.body}</p>
                      <p className="num text-sm text-ink-3">
                        {c.author} · {day(c.createdAt)}
                      </p>
                    </div>
                  ))}
                  <Composer key={p.id + p.comments.length} label={t("reply")} placeholder={t("replyPlaceholder")} pending={pending} onSubmit={(text) => onReply(p.id, text)} />
                  <Button size="sm" variant="ghost" className="self-start" disabled={pending} onClick={() => onResolve(p.id, !p.resolved)}>
                    {p.resolved ? t("reopen") : t("resolve")}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

function Composer({ label, placeholder, pending, autoFocus, onSubmit, onCancel }: { label: string; placeholder: string; pending: boolean; autoFocus?: boolean; onSubmit: (t: string) => void; onCancel?: () => void }) {
  const t = useTranslations("workspaceTools.proof");
  const [text, setText] = useState("");
  const send = () => text.trim() && onSubmit(text);
  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        aria-label={label}
        placeholder={placeholder}
        value={text}
        autoFocus={autoFocus}
        rows={2}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
          if (e.key === "Escape") onCancel?.();
        }}
        className={cx(fieldClass, "border-line-input px-2.5 py-1.5 text-base")}
      />
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-ink-3">{label}</span>
        {onCancel ? (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t("cancel")}
          </Button>
        ) : null}
        <Button size="sm" variant="primary" disabled={pending || !text.trim()} onClick={send}>
          {t("post")}
        </Button>
      </div>
    </div>
  );
}

/** Two versions side by side: one zoom, scroll kept in step. */
function Compare({ versions, ids, onChange, zoom, page, toolbar }: { versions: Version[]; ids: [string, string]; onChange: (ids: [string, string]) => void; zoom: number; page: number; toolbar: React.ReactNode }) {
  const t = useTranslations("workspaceTools.proof");
  const panes = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const driven = useRef<number | null>(null);

  function sync(from: number) {
    if (driven.current === from) {
      driven.current = null; // this scroll was ours
      return;
    }
    const a = panes[from].current!;
    const b = panes[1 - from].current!;
    const ratio = (n: number, d: number) => (d > 0 ? n / d : 0);
    driven.current = 1 - from;
    b.scrollTop = ratio(a.scrollTop, a.scrollHeight - a.clientHeight) * (b.scrollHeight - b.clientHeight);
    b.scrollLeft = ratio(a.scrollLeft, a.scrollWidth - a.clientWidth) * (b.scrollWidth - b.clientWidth);
  }

  return (
    <section className="flex flex-col gap-2" aria-label={t("compareVersions")}>
      <div className="flex flex-wrap items-center justify-end gap-3">{toolbar}</div>
      <div className="grid grid-cols-2 gap-3">
        {ids.map((id, i) => {
          const v = versions.find((x) => x.id === id) ?? versions[0];
          return (
            <div key={i} className="flex min-w-0 flex-col gap-2">
              <select
                aria-label={i ? t("rightVersion") : t("leftVersion")}
                value={v.id}
                onChange={(e) => onChange(i ? [ids[0], e.target.value] : [e.target.value, ids[1]])}
                className={selectClass}
              >
                {versions.map((x) => (
                  <option key={x.id} value={x.id}>
                    {t("versionOpen", { number: x.number, count: x.pins.filter((p) => !p.resolved).length })}
                  </option>
                ))}
              </select>
              <div ref={panes[i]} onScroll={() => sync(i)} className="h-[70vh] overflow-auto rounded-md border border-line bg-surface">
                <Stage version={v} zoom={zoom} page={page} pins={v.pins} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

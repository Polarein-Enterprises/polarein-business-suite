"use client";

/*
 * WS-17 quick capture, phone first. Pick a destination once (remembered on this device), then:
 * camera button → take photo → saved; voice button → speak → tap again → saved; or type and Save.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { capture } from "@/server/capture-actions";
import { uploadFile } from "@/lib/upload-client";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { errorText } from "@/lib/refusal";

type Group = { label: string; items: { id: string; title: string; table: boolean }[] };
type Status = { kind: "idle" } | { kind: "busy"; msg: string } | { kind: "done"; title: string; pageId: string } | { kind: "error"; msg: string };

const KEY = "pbs.capture.dest";
const svg = (d: React.ReactNode) => (
  <svg width={22} height={22} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);
const IconCamera = svg(
  <>
    <path d="M3 6.6h3l1.4-2h5.2l1.4 2h3v9H3z" />
    <circle cx="10" cy="10.8" r="2.8" />
  </>,
);
const IconMic = svg(
  <>
    <rect x="7.6" y="3" width="4.8" height="8.6" rx="2.4" />
    <path d="M4.8 9.6a5.2 5.2 0 0 0 10.4 0M10 14.8v2.4" />
  </>,
);
const IconStop = svg(<rect x="5.5" y="5.5" width="9" height="9" rx="1" />);

const stamp = () => new Date().toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function CaptureForm({ groups }: { groups: Group[] }) {
  const t = useTranslations("workspace.capture");
  const [dest, setDest] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null);
  const [seconds, setSeconds] = useState(0);
  const photo = useRef<HTMLInputElement>(null);
  const busy = status.kind === "busy";

  // The last destination, if it's still one I can see.
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    if (saved && groups.some((g) => g.items.some((i) => i.id === saved))) setDest(saved);
  }, [groups]);

  useEffect(() => {
    if (!recorder) return;
    setSeconds(0);
    const tick = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(tick);
  }, [recorder]);

  function choose(id: string) {
    setDest(id);
    localStorage.setItem(KEY, id);
  }

  async function save(file?: File, kind?: "image" | "audio") {
    if (!dest) return setStatus({ kind: "error", msg: t("chooseFirst") });
    setStatus({ kind: "busy", msg: file ? t("uploading") : t("saving") });
    try {
      const fileUrl = file ? await uploadFile(file, dest) : undefined;
      setStatus({ kind: "busy", msg: t("saving") });
      const label = `${kind === "image" ? "Photo" : kind === "audio" ? "Voice note" : "Note"} ${stamp()}`;
      const res = await capture({ destId: dest, text, fileUrl, kind, label });
      if (!res.ok) return setStatus({ kind: "error", msg: res.error });
      setText("");
      setStatus({ kind: "done", ...res.data });
    } catch (e) {
      setStatus({ kind: "error", msg: errorText(e, t("failed")) });
    }
  }

  async function toggleVoice() {
    if (recorder) return recorder.stop();
    if (!dest) return setStatus({ kind: "error", msg: t("chooseFirst") });
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
      return setStatus({ kind: "error", msg: t(window.isSecureContext ? "noRecord" : "insecure") });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return setStatus({ kind: "error", msg: t("allowMic") });
    }
    const type = ["audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      setRecorder(null);
      const mime = rec.mimeType || type || "audio/webm";
      void save(new File(chunks, `Voice note ${stamp()}.${mime.includes("mp4") ? "m4a" : "webm"}`, { type: mime }), "audio");
    };
    rec.start();
    setRecorder(rec);
    setStatus({ kind: "idle" });
  }

  const bigButton = "h-16 flex-1 flex-col gap-1 rounded-md text-sm";
  return (
    <div className="flex w-full max-w-xl flex-col gap-4">
      <h1 className="text-title font-semibold">{t("title")}</h1>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink">{t("saveTo")}</span>
        <select value={dest} onChange={(e) => choose(e.target.value)} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base")}>
          <option value="" disabled>
            {t("choose")}
          </option>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.items.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.table ? t("tableOption", { title: i.title }) : i.title}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      <textarea
        aria-label={t("note")}
        placeholder={t("placeholder")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) void save();
        }}
        rows={6}
        className={cx(fieldClass, "border-line-input min-h-40 px-3 py-2 text-md")}
      />

      <div className="flex gap-3">
        <Button size="lg" className={bigButton} disabled={busy || Boolean(recorder)} onClick={() => photo.current?.click()}>
          {IconCamera}
          {t("photo")}
        </Button>
        <Button size="lg" variant={recorder ? "danger" : "secondary"} className={bigButton} disabled={busy} onClick={() => void toggleVoice()} aria-pressed={Boolean(recorder)}>
          {recorder ? IconStop : IconMic}
          {recorder ? t("stop", { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, "0") }) : t("voice")}
        </Button>
      </div>
      <input
        ref={photo}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void save(file, "image");
        }}
      />

      <Button variant="primary" size="lg" disabled={busy || Boolean(recorder) || !text.trim()} onClick={() => void save()}>
        {t("saveNote")}
      </Button>

      <p role="status" aria-live="polite" className={cx("min-h-5 text-sm", status.kind === "error" ? "text-danger-ink" : status.kind === "done" ? "text-success-ink" : "text-ink-3")}>
        {status.kind === "busy" && status.msg}
        {status.kind === "error" && status.msg}
        {status.kind === "done" && (
          <>
            {t("savedTo")}{" "}
            <Link href={`/p/${status.pageId}`} className="font-medium text-accent-text underline-offset-4 hover:underline">
              {status.title}
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

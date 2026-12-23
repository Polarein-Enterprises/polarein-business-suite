"use client";

/*
 * Settings ▸ Account ▸ Voice profile (docs/spec/7.3.md v2 box, MT-21): explicit consent, then about 30 seconds of the
 * person reading aloud, recorded in the browser (MediaRecorder) and sent to POST /api/meetings/voice?consent=1.
 * The speaker model on this server (sherpa-onnx) turns it into a profile; without it, recording is off and the page says why.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { deleteVoiceProfile } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Section } from "../org/autosave";
import { errorText } from "@/lib/refusal";

type Profile = { status: "pending" | "ready" | "failed"; error: string | null; consentedAt: string | Date | null; updatedAt: string | Date };
const SECONDS = 30;
const MIN_SECONDS = 15;
const PASSAGE =
  "Good morning, everyone. Let’s go through yesterday’s work, today’s plan and anything that is stuck. I finished the client deck and sent it for review. Today I will update the budget sheet, call the vendor about the delivery date, and share the meeting notes by five o’clock. Nothing is blocking me right now.";
/** The browser's own zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function VoiceProfile({ profile, serviceConfigured, consentText, guest }: { profile: Profile | null; serviceConfigured: boolean; consentText: string; guest: boolean }) {
  const t = useTranslations("settings.voice");
  const loc = useUserLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [recording, setRecording] = useState(!profile);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();

  if (guest) return <p className="text-sm text-ink-3">{t("voiceProfilesAreFor")}</p>;

  const intro = (
    <p className="text-sm text-ink-3">
      {t("withAVoiceProfile")}
    </p>
  );
  const notSetUp = (
    <div role="status" className="rounded-sm border border-line bg-surface-sunken p-3 text-sm text-ink-2">
      <p className="font-medium text-ink">{t("voiceProfilesArentSet")}</p>
      <p>{t.rich("speakerModelMissing", { code: () => <code className="num">{t("sherpaEmbeddingModel")}</code>, kbd: () => <code className="num">{t("scriptsSetupTranscriptionSh")}</code> })}</p>
    </div>
  );

  return (
    <div className="flex flex-col gap-8">
      {intro}
      {profile ? (
        <Section title={t("yourVoiceProfile")}>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-ink-3">{t("status")}</dt>
            <dd className={profile.status === "failed" ? "text-danger-ink" : "text-ink"}>
              {profile.status === "ready"
                ? t("ready")
                : profile.status === "failed"
                  ? t("couldntMake", { detail: profile.error ? `: ${profile.error}` : "." })
                  : serviceConfigured
                    ? t("processing")
                    : t("savedWaiting")}
            </dd>
            <dt className="text-ink-3">{t("agreedOn")}</dt>
            <dd className="num text-ink">{profile.consentedAt ? formatDate(profile.consentedAt, loc, { locale: "en-IN", timeZone: here() }, { day: "numeric", month: "short", year: "numeric" }) : "—"}</dd>
          </dl>
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {!recording && serviceConfigured ? <Button onClick={() => setRecording(true)}>{t("recordAgain")}</Button> : null}
            {profile.status === "pending" ? <Button variant="ghost" onClick={() => router.refresh()}>{t("checkAgain")}</Button> : null}
            <Button variant="danger" onClick={() => setDeleting(true)}>
              {t("deleteVoiceProfile")}
            </Button>
          </div>
        </Section>
      ) : null}

      {!serviceConfigured ? notSetUp : recording ? <Enrol consentText={consentText} onDone={() => (setRecording(false), router.refresh())} onCancel={profile ? () => setRecording(false) : undefined} /> : null}

      <p className="text-sm text-ink-3">{t("aVoiceProfileIs")}</p>

      {deleting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(false)}
          title={t("deleteYourVoiceProfile")}
          description={t("yourRecordingAndProfile")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleting(false)}>
                {t("cancel")}
              </Button>
              <Button
                variant="danger"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await deleteVoiceProfile();
                    setDeleting(false);
                    if (!r.ok) return setError(r.error);
                    setRecording(true);
                    router.refresh();
                  })
                }
              >
                {t("delete")}
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}

/** Consent, then record (up to 30 s, stop after 15), listen back, save. */
function Enrol({ consentText, onDone, onCancel }: { consentText: string; onDone: () => void; onCancel?: () => void }) {
  const t = useTranslations("settings.voice");
  const [agreed, setAgreed] = useState(false);
  const [phase, setPhase] = useState<"idle" | "recording" | "review" | "saving">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; url: string } | null>(null);
  const [error, setError] = useState<string>();
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const stopAll = () => {
    clearInterval(timer.current);
    if (rec.current?.state === "recording") rec.current.stop();
  };
  useEffect(() => () => {
    clearInterval(timer.current);
    rec.current?.stream.getTracks().forEach((t) => t.stop());
  }, []);
  useEffect(() => () => void (clip && URL.revokeObjectURL(clip.url)), [clip]);

  async function begin() {
    setError(undefined);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return setError(t(window.isSecureContext ? "cantRecord" : "insecure"));
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return setError(t("allowMicrophone"));
    }
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m));
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const parts: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && parts.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(parts, { type: r.mimeType || mime || "audio/webm" });
      setClip({ blob, url: URL.createObjectURL(blob) });
      setPhase("review");
    };
    rec.current = r;
    r.start(1000);
    setElapsed(0);
    setPhase("recording");
    const t0 = Date.now();
    timer.current = window.setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      setElapsed(s);
      if (s >= SECONDS) stopAll();
    }, 250);
  }

  async function save() {
    if (!clip) return;
    setPhase("saving");
    setError(undefined);
    try {
      const res = await fetch("/api/meetings/voice?consent=1", { method: "POST", headers: { "content-type": clip.blob.type || "audio/webm" }, body: clip.blob });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? t("couldntSave"));
      onDone();
    } catch (e) {
      setError(errorText(e, t("couldntSave")));
      setPhase("review");
    }
  }

  return (
    <Section title={t("recordYourVoice")} hint={t("about30SecondsOf")}>
      <div className="flex flex-col gap-3 rounded-sm border border-line p-3">
        <p className="text-sm text-ink">{consentText}</p>
        <label className="flex items-start gap-2 text-sm font-medium text-ink">
          <input type="checkbox" className="mt-0.5" checked={agreed} disabled={phase !== "idle"} onChange={(e) => setAgreed(e.target.checked)} />{t("iAgree")}
        </label>
      </div>

      {phase === "recording" ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-2">{t("readThisAloudAt")}</p>
          <blockquote className="border-l-2 border-accent pl-3 text-base text-ink">{PASSAGE}</blockquote>
          <ProgressBar percent={(elapsed / SECONDS) * 100} label={t("recording")} />
          <p role="status" aria-live="polite" className="num text-sm text-ink-3">
            {t("recordingProgress", { elapsed: String(elapsed), total: String(SECONDS) })}
          </p>
          <div>
            <Button onClick={stopAll} disabled={elapsed < MIN_SECONDS}>
              {elapsed < MIN_SECONDS ? t("stopAfter", { seconds: String(MIN_SECONDS) }) : t("stop")}
            </Button>
          </div>
        </div>
      ) : phase === "review" || phase === "saving" ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-2">{t("listenBackIfIts")}</p>
          {clip ? <audio controls src={clip.url} className="w-full max-w-md" /> : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={save} disabled={phase === "saving"}>
              {phase === "saving" ? t("saving") : t("saveVoiceProfile")}
            </Button>
            <Button variant="ghost" disabled={phase === "saving"} onClick={() => (setClip(null), begin())}>
              {t("recordAgain")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={!agreed} onClick={begin}>
            {t("startRecording")}
          </Button>
          {onCancel ? (
            <Button variant="ghost" onClick={onCancel}>
              {t("cancel")}
            </Button>
          ) : null}
        </div>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </Section>
  );
}

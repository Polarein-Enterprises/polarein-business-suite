"use client";

/*
 * Settings ▸ Account ▸ Voice profile (docs/spec/7.3.md v2 box, MT-21): explicit consent, then about 30 seconds of the
 * person reading aloud, recorded in the browser (MediaRecorder) and sent to POST /api/meetings/voice?consent=1.
 * The speaker model on this server (sherpa-onnx) turns it into a profile; without it, recording is off and the page says why.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { deleteVoiceProfile } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Section } from "../org/autosave";

type Profile = { status: "pending" | "ready" | "failed"; error: string | null; consentedAt: string | Date | null; updatedAt: string | Date };
const SECONDS = 30;
const MIN_SECONDS = 15;
const PASSAGE =
  "Good morning, everyone. Let’s go through yesterday’s work, today’s plan and anything that is stuck. I finished the client deck and sent it for review. Today I will update the budget sheet, call the vendor about the delivery date, and share the meeting notes by five o’clock. Nothing is blocking me right now.";
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });

export function VoiceProfile({ profile, serviceConfigured, consentText, guest }: { profile: Profile | null; serviceConfigured: boolean; consentText: string; guest: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [recording, setRecording] = useState(!profile);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();

  if (guest) return <p className="text-sm text-ink-3">Voice profiles are for members of the organisation. Guests are named by hand on meeting transcripts.</p>;

  const intro = (
    <p className="text-sm text-ink-3">
      With a voice profile, meeting transcripts suggest your name when you speak, instead of “Speaker 1”. Anyone can correct a suggestion. It’s optional: without one, people name you by hand.
    </p>
  );
  const notSetUp = (
    <div role="status" className="rounded-sm border border-line bg-surface-sunken p-3 text-sm text-ink-2">
      <p className="font-medium text-ink">Voice profiles aren’t set up on this server.</p>
      <p>The speaker model that turns a recording into a profile isn’t installed (the server needs <code className="num">SHERPA_EMBEDDING_MODEL</code>; see <code className="num">scripts/setup-transcription.sh</code>), so recording is off for now. Ask whoever runs the server. Transcripts still work and speakers can be named by hand.</p>
    </div>
  );

  return (
    <div className="flex flex-col gap-8">
      {intro}
      {profile ? (
        <Section title="Your voice profile">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-ink-3">Status</dt>
            <dd className={profile.status === "failed" ? "text-danger-ink" : "text-ink"}>
              {profile.status === "ready"
                ? "Ready. Your name is suggested on transcripts."
                : profile.status === "failed"
                  ? `Couldn’t make the profile${profile.error ? `: ${profile.error}` : "."} Record again.`
                  : serviceConfigured
                    ? "Processing. This takes a minute or two."
                    : "Saved, waiting for the speaker model to be set up on this server."}
            </dd>
            <dt className="text-ink-3">Agreed on</dt>
            <dd className="num text-ink">{profile.consentedAt ? day.format(new Date(profile.consentedAt)) : "—"}</dd>
          </dl>
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {!recording && serviceConfigured ? <Button onClick={() => setRecording(true)}>Record again</Button> : null}
            {profile.status === "pending" ? <Button variant="ghost" onClick={() => router.refresh()}>Check again</Button> : null}
            <Button variant="danger" onClick={() => setDeleting(true)}>
              Delete voice profile
            </Button>
          </div>
        </Section>
      ) : null}

      {!serviceConfigured ? notSetUp : recording ? <Enrol consentText={consentText} onDone={() => (setRecording(false), router.refresh())} onCancel={profile ? () => setRecording(false) : undefined} /> : null}

      <p className="text-sm text-ink-3">A voice profile is a biometric. It’s used only in this organisation, deleted when you delete it here or leave the organisation, and never shared.</p>

      {deleting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(false)}
          title="Delete your voice profile?"
          description="Your recording and profile are deleted for good. Transcripts stop suggesting your name; names already on transcripts stay."
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleting(false)}>
                Cancel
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
                Delete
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
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return setError("This browser can’t record audio. Try Chrome, Edge, Firefox or Safari.");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return setError("Allow the microphone for this site in your browser, then try again.");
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
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Couldn’t save the recording. Try again.");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save the recording. Try again.");
      setPhase("review");
    }
  }

  return (
    <Section title="Record your voice" hint="About 30 seconds of you reading aloud, somewhere quiet.">
      <div className="flex flex-col gap-3 rounded-sm border border-line p-3">
        <p className="text-sm text-ink">{consentText}</p>
        <label className="flex items-start gap-2 text-sm font-medium text-ink">
          <input type="checkbox" className="mt-0.5" checked={agreed} disabled={phase !== "idle"} onChange={(e) => setAgreed(e.target.checked)} />I agree
        </label>
      </div>

      {phase === "recording" ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-2">Read this aloud at your normal pace:</p>
          <blockquote className="border-l-2 border-accent pl-3 text-base text-ink">{PASSAGE}</blockquote>
          <ProgressBar percent={(elapsed / SECONDS) * 100} label="Recording" />
          <p role="status" aria-live="polite" className="num text-sm text-ink-3">
            Recording… {elapsed} of {SECONDS} seconds
          </p>
          <div>
            <Button onClick={stopAll} disabled={elapsed < MIN_SECONDS}>
              {elapsed < MIN_SECONDS ? `Stop (after ${MIN_SECONDS} s)` : "Stop"}
            </Button>
          </div>
        </div>
      ) : phase === "review" || phase === "saving" ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-2">Listen back. If it’s clear, save it.</p>
          {clip ? <audio controls src={clip.url} className="w-full max-w-md" /> : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={save} disabled={phase === "saving"}>
              {phase === "saving" ? "Saving…" : "Save voice profile"}
            </Button>
            <Button variant="ghost" disabled={phase === "saving"} onClick={() => (setClip(null), begin())}>
              Record again
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={!agreed} onClick={begin}>
            Start recording
          </Button>
          {onCancel ? (
            <Button variant="ghost" onClick={onCancel}>
              Cancel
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

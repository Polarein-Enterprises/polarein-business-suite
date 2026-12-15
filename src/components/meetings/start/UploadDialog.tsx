"use client";

/*
 * 7.3 Upload a recording (spec "Uploading a recording", MT-8; "Phone call" is MT-22's import path). The file goes up
 * in 8 MB pieces, each with its sha256, to PUT /api/meetings/recordings/{id}/chunks. The recording id is kept per
 * file (name, size, last modified) in localStorage, so picking the same file again sends only the missing pieces.
 */
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { DateField } from "@/components/ui/DatePicker";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { cx } from "@/components/ui/cx";
import { IconAtRisk, IconCalendar, IconUpload } from "@/components/ui/icons";
import { NO_AI_KEY } from "@/lib/meetings/settings";
import { completeUpload, deleteMeeting, startUpload } from "@/server/meeting-actions";
import { AttendeePicker, type Attendee } from "./AttendeePicker";
import { PagePicker, type PageRef } from "./PagePicker";
import { attendeesFor, autoTitle, checkboxClass, LanguageSelect, TemplateSelect, type Language, type MeetingFormContext } from "./StartDialog";

const EXTS = ["mp3", "m4a", "wav", "ogg", "webm", "mp4", "mov", "aac", "flac"]; // UPLOAD_EXTS in server/meetings/service.ts
const PIECE = 8 * 1024 * 1024;
const MB = 1024 * 1024;
const storeKey = (f: File) => `pbs:meeting-upload:${f.name}:${f.size}:${f.lastModified}`;

const pad = (n: number) => String(n).padStart(2, "0");
/** The DatePicker's wall-clock "YYYY-MM-DDTHH:mm" in this browser's time. */
const localStamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const mb = (bytes: number) => (bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0);

async function sha256(buf: ArrayBuffer) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Sends the pieces the server doesn't have yet. Throws Error(message for the person). */
async function sendPieces(file: File, recordingId: string, have: Set<number>, signal: AbortSignal, onBytes: (n: number) => void) {
  const count = Math.ceil(file.size / PIECE);
  let done = [...have].reduce((s, seq) => s + Math.min(PIECE, file.size - seq * PIECE), 0);
  onBytes(done);
  for (let seq = 0; seq < count; seq++) {
    if (have.has(seq)) continue;
    const buf = await file.slice(seq * PIECE, Math.min(file.size, (seq + 1) * PIECE)).arrayBuffer();
    const hash = await sha256(buf);
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const res = await fetch(`/api/meetings/recordings/${recordingId}/chunks?channel=upload&seq=${seq}&startMs=0&durationMs=0&sha256=${hash}`, {
        method: "PUT",
        body: buf,
        headers: { "Content-Type": file.type || "application/octet-stream" },
        signal,
      }).catch((e) => (signal.aborted ? Promise.reject(e) : null));
      if (res?.ok) break;
      const body = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {};
      // Network trouble and server hiccups are retried; a refusal (4xx) is final and its message shown.
      if ((res && res.status < 500) || attempt >= 3) throw new Error(body.error ?? "The upload stopped. Check the connection, then pick the file again to resume.");
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
    done += buf.byteLength;
    onBytes(done);
  }
}

export function UploadDialog({ open, onOpenChange, maxUploadMb, ...ctx }: MeetingFormContext & { open: boolean; onOpenChange: (open: boolean) => void; maxUploadMb: number }) {
  // While a file is going up, only "Cancel upload" closes the dialog.
  const busy = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => (o || !busy.current) && onOpenChange(o)} title="Upload recording" description="A recording made elsewhere, such as a phone call or a voice memo." className="max-w-xl">
      <UploadForm {...ctx} maxUploadMb={maxUploadMb} busy={busy} close={() => onOpenChange(false)} />
    </Dialog>
  );
}

function UploadForm({ templates, people, defaultLanguage, timeZone, aiReady, maxUploadMb, busy, close }: MeetingFormContext & { maxUploadMb: number; busy: { current: boolean }; close: () => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [length, setLength] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const t = templates.find((x) => x.id === templateId);
  const [title, setTitle] = useState<string | null>(null);
  const [language, setLanguage] = useState<Language>(t?.defaultLanguage ?? defaultLanguage);
  const [heldAt, setHeldAt] = useState(() => localStamp(new Date()));
  const [kind, setKind] = useState<"upload" | "phone_call">("upload");
  const [phone, setPhone] = useState("");
  const [attendees, setAttendees] = useState<Attendee[]>(() => attendeesFor(t, people));
  const [page, setPage] = useState<PageRef | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ sent: number; meetingId: string; resumed: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const held = new Date(heldAt);
  const future = held.getTime() > Date.now() + 60_000;
  const shownTitle = title ?? autoTitle(t, page, Number.isNaN(held.getTime()) ? new Date() : held, timeZone);

  const choose = (f: File | undefined) => {
    setError(null);
    setLength(null);
    if (!f) return;
    const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
    if (!EXTS.includes(ext)) return (setFile(null), setError("Upload an mp3, m4a, wav, ogg, webm, mp4, mov, aac or flac file."));
    if (f.size > maxUploadMb * MB) return (setFile(null), setError(`This file is larger than the ${maxUploadMb} MB limit.`));
    setFile(f);
    // The length, read in the browser (best effort; some formats don't say).
    const url = URL.createObjectURL(f);
    const media = document.createElement(f.type.startsWith("video/") ? "video" : "audio");
    media.preload = "metadata";
    media.onloadedmetadata = () => (Number.isFinite(media.duration) && setLength(media.duration), URL.revokeObjectURL(url));
    media.onerror = () => URL.revokeObjectURL(url);
    media.src = url;
  };

  const pickTemplate = (id: string) => {
    const next = templates.find((x) => x.id === id);
    setTemplateId(id);
    setLanguage(next?.defaultLanguage ?? defaultLanguage);
    setAttendees(attendeesFor(next, people));
  };

  const upload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !consent || future || progress || starting) return;
    setError(null);
    setStarting(true);
    busy.current = true;
    const key = storeKey(file);
    let saved: { meetingId: string; recordingId: string } | null = null;
    let have = new Set<number>();
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {}
    if (saved) {
      // Resume only when the earlier upload is still open; otherwise start a new meeting.
      const res = await fetch(`/api/meetings/recordings/${saved.recordingId}/chunks`).catch(() => null);
      const body = res?.ok ? ((await res.json()) as { status: string; seqs: { channel: string; seq: number }[] }) : null;
      if (body?.status === "open") have = new Set(body.seqs.filter((s) => s.channel === "upload").map((s) => s.seq));
      else (localStorage.removeItem(key), (saved = null));
    }
    if (!saved) {
      const r = await startUpload({
        templateId: templateId || null,
        title: shownTitle.trim(),
        language,
        attendees,
        linkedPageId: page?.id ?? null,
        consent: true,
        sourceName: file.name,
        sizeBytes: file.size,
        heldAt: held.toISOString(),
        kind,
        phoneNumber: kind === "phone_call" ? phone.trim() || null : null,
      });
      if (!r.ok || !r.data.recordingId) {
        busy.current = false;
        setStarting(false);
        return setError(r.ok ? "Something went wrong. Try again." : r.error);
      }
      saved = { meetingId: r.data.meetingId, recordingId: r.data.recordingId };
      localStorage.setItem(key, JSON.stringify(saved));
    }
    const { meetingId, recordingId } = saved;
    setProgress({ sent: 0, meetingId, resumed: have.size > 0 });
    setStarting(false);
    abort.current = new AbortController();
    try {
      await sendPieces(file, recordingId, have, abort.current.signal, (sent) => setProgress((p) => p && { ...p, sent }));
      const done = await completeUpload(recordingId);
      if (!done.ok) throw new Error(done.error);
      localStorage.removeItem(key);
      busy.current = false;
      router.push(`/meetings/${meetingId}`);
    } catch (err) {
      if (abort.current.signal.aborted) return;
      busy.current = false;
      setProgress(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const cancel = async () => {
    if (!progress || !file) return;
    abort.current?.abort();
    localStorage.removeItem(storeKey(file));
    await deleteMeeting(progress.meetingId);
    busy.current = false;
    close();
    router.refresh();
  };

  if (progress && file) {
    const pct = Math.round((progress.sent / file.size) * 100);
    return (
      <div className="flex flex-col gap-4" aria-live="polite">
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate font-medium text-ink">{file.name}</span>
            <span className="num shrink-0 text-ink-3">
              {mb(progress.sent)} of {mb(file.size)} MB
            </span>
          </div>
          <ProgressBar percent={pct} label="Upload progress" />
          <p className="text-sm text-ink-3">{progress.resumed ? "Resuming the earlier upload of this file. " : ""}Keep this window open until the upload finishes.</p>
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" onClick={() => void cancel()}>
            Cancel upload
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={upload} className="flex flex-col gap-4">
      <label
        onDragOver={(e) => (e.preventDefault(), setDragging(true))}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => (e.preventDefault(), setDragging(false), choose(e.dataTransfer.files[0]))}
        className={cx(
          "flex cursor-pointer flex-col items-center gap-1.5 rounded-md border border-dashed px-4 py-6 text-center transition-colors has-focus-visible:outline-2 has-focus-visible:outline-(--accent-mark)",
          dragging ? "border-accent bg-accent-soft" : "border-line-strong hover:bg-hover",
        )}
      >
        <input type="file" className="sr-only" accept={EXTS.map((x) => `.${x}`).join(",")} onChange={(e) => choose(e.target.files?.[0])} />
        <IconUpload size={20} className="text-ink-3" />
        {file ? (
          <>
            <span className="max-w-full truncate text-sm font-medium text-ink">{file.name}</span>
            <span className="num text-sm text-ink-3">
              {mb(file.size)} MB{length ? ` · ${Math.max(1, Math.round(length / 60))} min` : ""} · Choose another
            </span>
          </>
        ) : (
          <>
            <span className="text-sm font-medium text-ink">Drop a recording here, or choose a file</span>
            <span className="text-sm text-ink-3">mp3, m4a, wav, ogg, webm, mp4, mov, aac or flac, up to {maxUploadMb} MB</span>
          </>
        )}
      </label>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium text-ink-2">Kind</legend>
        <div className="flex gap-4">
          {(["upload", "phone_call"] as const).map((k) => (
            <label key={k} className="flex cursor-pointer items-center gap-2 text-sm text-ink">
              <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} className="size-4 accent-(--accent)" />
              {k === "upload" ? "Recording" : "Phone call"}
            </label>
          ))}
        </div>
        {kind === "phone_call" ? <Input aria-label="Phone number (optional)" type="tel" placeholder="Phone number (optional)" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-1 sm:w-64" /> : null}
        {kind === "phone_call" ? <p className="mt-1 text-sm text-ink-3">Phone connector not set up. Calls on company numbers will arrive here by themselves once it is; for now, upload the recording.</p> : null}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type">{(f) => <TemplateSelect {...f} templates={templates} value={templateId} onChange={pickTemplate} />}</Field>
        <Field label="Language">{(f) => <LanguageSelect {...f} value={language} onChange={setLanguage} />}</Field>
      </div>
      <Field label="Title">{(f) => <Input {...f} value={shownTitle} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}</Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink-2">Date held</span>
        <DateField label="Date held" value={heldAt} time onChange={(v) => v && setHeldAt(v)} className={cx(fieldClass, "border-line-input flex h-11 items-center gap-2 px-2.5 text-left text-base sm:w-64 min-[768px]:h-8")}>
          <IconCalendar size={14} className="text-ink-3" />
          <span className="num">{held.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span>
        </DateField>
        {future ? <p className="text-sm text-danger-ink">The date held can&rsquo;t be in the future.</p> : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink-2">Attendees</span>
        <AttendeePicker people={people} value={attendees} onChange={setAttendees} />
      </div>
      <div className="flex flex-col items-start gap-1.5">
        <span className="text-sm font-medium text-ink-2">Project or client</span>
        <PagePicker value={page} onChange={setPage} />
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line bg-surface p-3 text-sm font-medium text-ink">
        <input type="checkbox" required className={checkboxClass} checked={consent} onChange={(e) => setConsent(e.target.checked)} />I may upload this, and the people in it know it was recorded
      </label>
      {!aiReady ? <p className="text-sm text-ink-3">{NO_AI_KEY}</p> : null}
      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!file || !consent || future || starting}>
          {starting ? "Starting…" : "Upload"}
        </Button>
      </div>
    </form>
  );
}

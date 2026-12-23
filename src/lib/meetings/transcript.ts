/* 7.3 transcript helpers: splitting long passages, word counts, echo lines, speaker names, times. Pure. */

export type Seg = { startMs: number; endMs: number; text: string; speaker?: string; language?: string; confidence?: number; unsure?: string[] };

export const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean);
export const wordCount = (t: string) => words(t).length;

/** mm:ss, or h:mm:ss past an hour. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Long finals are cut at sentence ends (। . ? !) into passages of at most `max` characters, times shared out by
 * length. A sentence longer than `max` is cut at the last space before it.
 */
export function splitLong<T extends Seg>(seg: T, max = 400): T[] {
  const text = seg.text.trim();
  if (text.length <= max) return [{ ...seg, text }];
  const sentences = text.match(/[^.?!।]+[.?!।]*\s*/gu) ?? [text];
  const parts: string[] = [];
  let cur = "";
  for (let sn of sentences) {
    while (sn.length > max) {
      const cut = sn.lastIndexOf(" ", max) > 0 ? sn.lastIndexOf(" ", max) : max;
      if (cur) parts.push(cur), (cur = "");
      parts.push(sn.slice(0, cut));
      sn = sn.slice(cut);
    }
    if ((cur + sn).length > max && cur) parts.push(cur), (cur = "");
    cur += sn;
  }
  if (cur.trim()) parts.push(cur);
  const clean = parts.map((p) => p.trim()).filter(Boolean);
  const total = clean.reduce((n, p) => n + p.length, 0);
  const span = seg.endMs - seg.startMs;
  let at = seg.startMs;
  return clean.map((p, i) => {
    const end = i === clean.length - 1 ? seg.endMs : at + Math.round((span * p.length) / total);
    const out = { ...seg, text: p, startMs: at, endMs: Math.max(at, end) };
    at = out.endMs;
    return out;
  });
}

/**
 * Echo (spec Recording logic 8): an "us" line is suppressed when it overlaps a "them" line by at least half its
 * length and shares at least 80% of its words.
 */
export function echoIds(segs: { id: string; speakerLabel: string; channel?: string; startMs: number; endMs: number; text: string }[]): string[] {
  // The meeting tab is "them" even once live speaker labels (speaker_1...) replace that word.
  const them = segs.filter((s) => s.speakerLabel === "them" || s.channel === "tab");
  const out: string[] = [];
  for (const us of segs) {
    if (us.speakerLabel !== "us") continue;
    const len = Math.max(1, us.endMs - us.startMs);
    const uw = words(us.text);
    if (!uw.length) continue;
    for (const t of them) {
      const overlap = Math.min(us.endMs, t.endMs) - Math.max(us.startMs, t.startMs);
      if (overlap < len / 2) continue;
      const tw = new Set(words(t.text));
      if (uw.filter((w) => tw.has(w)).length / uw.length >= 0.8) {
        out.push(us.id);
        break;
      }
    }
  }
  return out;
}

/** Share of a's words found in b (for "same action item" when regenerating). */
export function wordOverlap(a: string, b: string): number {
  const aw = words(a);
  if (!aw.length) return 0;
  const bw = new Set(words(b));
  return aw.filter((w) => bw.has(w)).length / aw.length;
}

const FREE_MAIL = new Set(["gmail", "googlemail", "yahoo", "hotmail", "outlook", "live", "icloud", "me", "proton", "protonmail", "aol", "rediffmail", "msn"]);
/** MT-7: the company a work email points to ("neha@acme-labs.co.in" -> "Acme Labs"); null for free mail or no email. */
export function companyOf(email: string | null | undefined): string | null {
  const host = email?.split("@")[1]?.toLowerCase().trim();
  if (!host) return null;
  const parts = host.split(".");
  const second = parts.length > 2 && parts.at(-2)!.length <= 3 && parts.at(-1)!.length === 2 ? parts.at(-3)! : (parts.at(-2) ?? "");
  if (!second || FREE_MAIL.has(second)) return null;
  return second.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

/** The name a transcript line shows: the attendee who owns the label, else a default for it. */
export function speakerName(label: string, owners: Map<string, string>, mode: string, recorderName?: string): string {
  const named = owners.get(label);
  if (named) return named;
  // On a phone call the sides come from the recording's two channels; whoever connected the phone system need not be on it.
  if (label === "us") return mode === "phone_call" ? "Us" : (recorderName ?? "Us");
  if (label === "them") return "Them";
  if (label === "room") return "Room";
  const mic = /^mic_(\d+)$/.exec(label)?.[1]; // another voice at the recorder's own microphone
  if (mic) return `Speaker ${mic}`;
  const n = /^speaker_(\d+)$/.exec(label)?.[1];
  if (n) return mode === "online" || mode === "phone_call" ? `Client speaker ${n}` : `Speaker ${n}`;
  return "Unknown speaker";
}

/** Our label for a provider's speaker on a channel (spec Live logic 3). */
export function labelFor(channel: "mic" | "tab" | "upload", mode: string, providerSpeaker?: string): string {
  if (mode === "online") return channel === "tab" ? (providerSpeaker && /^speaker_\d+$/.test(providerSpeaker) ? providerSpeaker : "them") : "us";
  if (mode === "phone_call" && (providerSpeaker === "us" || providerSpeaker === "them")) return providerSpeaker; // 7.9: the side a channel carries
  if (providerSpeaker) return /^speaker_\d+$/.test(providerSpeaker) ? providerSpeaker : `speaker_${providerSpeaker}`;
  return channel === "upload" ? "unknown" : "room";
}

/** p50 and p95 of delays (ms), keeping the newest 200 samples. */
export function delayMetrics(samples: number[]) {
  const kept = samples.slice(-200);
  const sorted = [...kept].sort((a, b) => a - b);
  const at = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : undefined);
  return { samples: kept, p50: at(0.5), p95: at(0.95) };
}

/** Recording time with pauses left out: the sum of each recording stretch. */
export function recordedMs(startedAt: Date, endedAt: Date, pauses: { wall_start: string; wall_end?: string }[]): number {
  let ms = endedAt.getTime() - startedAt.getTime();
  for (const p of pauses) ms -= Math.max(0, Math.min(endedAt.getTime(), p.wall_end ? Date.parse(p.wall_end) : endedAt.getTime()) - Date.parse(p.wall_start));
  return Math.max(0, ms);
}

/** Merge a new gap into existing ones of the same channel: overlapping or touching ranges join. */
export function mergeGaps(gaps: { startMs: number; endMs: number }[], add: { startMs: number; endMs: number }) {
  let { startMs, endMs } = add;
  const absorbed: number[] = [];
  gaps.forEach((g, i) => {
    if (g.startMs <= endMs && g.endMs >= startMs) {
      startMs = Math.min(startMs, g.startMs);
      endMs = Math.max(endMs, g.endMs);
      absorbed.push(i);
    }
  });
  return { startMs, endMs, absorbed };
}

/** Missing coverage of [0, totalMs] by chunks (start, duration), beyond `slackMs`, minus known gaps. */
export function coverageHoles(chunks: { startMs: number; durationMs: number }[], totalMs: number, slackMs = 2000): { startMs: number; endMs: number }[] {
  const sorted = [...chunks].sort((a, b) => a.startMs - b.startMs);
  const holes: { startMs: number; endMs: number }[] = [];
  let at = 0;
  for (const c of sorted) {
    if (c.startMs - at > slackMs) holes.push({ startMs: at, endMs: c.startMs });
    at = Math.max(at, c.startMs + c.durationMs);
  }
  if (totalMs - at > slackMs) holes.push({ startMs: at, endMs: totalMs });
  return holes;
}

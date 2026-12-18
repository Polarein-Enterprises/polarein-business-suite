"use client";
import { sendVerdict } from "@/lib/meetings/capture-rules";

async function sha256(buf: ArrayBuffer) {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One PUT of a safety-copy piece through the chunks route (live recording and recovery share it). Never throws. */
export async function sendPiece(recordingId: string, p: { channel: string; seq: number; startMs: number; durationMs: number; blob: Blob }) {
  try {
    const buf = await p.blob.arrayBuffer();
    const hash = await sha256(buf);
    const q = new URLSearchParams({ channel: p.channel, seq: String(p.seq), startMs: String(Math.round(p.startMs)), durationMs: String(Math.round(p.durationMs)), sha256: hash });
    const r = await fetch(`/api/meetings/recordings/${recordingId}/chunks?${q}`, { method: "PUT", body: buf, headers: { "Content-Type": p.blob.type || "audio/webm" } });
    const same = r.ok && ((await r.json().catch(() => ({}))) as { sha256?: string }).sha256 === hash;
    return sendVerdict(r.status, same);
  } catch {
    return "retry" as const; // offline
  }
}

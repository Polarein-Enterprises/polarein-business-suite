/*
 * WS-18 proofing: the pure rules shared by the proof view, its server code and the editor's
 * "Open proofing" link. No server imports.
 */
import { isInline } from "./files";
import { fileIdOf, isFileUrl } from "./teamspace-icon";

export type ProofKind = "image" | "pdf" | "video";

/** What a file is proofed as, or null if it can't be (audio, documents, anything we wouldn't show inline). */
export function proofKind(mime: string): ProofKind | null {
  if (!isInline(mime) || mime.startsWith("audio/")) return null;
  return mime === "application/pdf" ? "pdf" : mime.startsWith("video/") ? "video" : "image";
}

/**
 * The proofing view for a block's or file chip's URL ("/api/files/<id>"), or null for other links.
 * Use it for an "Open proofing" link on image, PDF and video blocks.
 */
export const proofHref = (url: string | undefined | null) => (url && isFileUrl(url) ? `/proof/${fileIdOf(url)}` : null);

/** A click inside the media box as hundredths of a percent (0–10000), the unit pins are stored in. */
export const toBasisPoints = (offset: number, size: number) => Math.round(Math.min(1, Math.max(0, size > 0 ? offset / size : 0)) * 10000);

/** Video pins show while the playhead is within this of their time. */
export const PIN_WINDOW_MS = 1500;
export const pinVisibleAt = (pinMs: number | null, nowMs: number) => pinMs === null || Math.abs(pinMs - nowMs) <= PIN_WINDOW_MS;

export const formatTime = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

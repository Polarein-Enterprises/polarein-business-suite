/*
 * 7.3 MT-23 Polarein Notetaker: pure rules (the settings page, the meeting page, the scheduler and the tests share them).
 * The bot is a visible participant that joins a scheduled online meeting a minute early, streams its audio to the
 * speech service on this server, and leaves when the meeting ends. Per-meeting state lives in meetings.options.nt;
 * the per-meeting switch is meetings.options.notetaker (false = off, missing = the organisation's default).
 */
import type { MeetingSettings } from "./settings";

export const NOTETAKER_NAME = "Polarein Notetaker";
/** The bot knocks this long before the start time. */
export const LEAD_MS = 60_000;
/** A meeting with no end time is treated as this long when deciding whether it is over. */
export const DEFAULT_LENGTH_MS = 60 * 60_000;
/** Failed joins are tried again this many times (spaced by RETRY_MS) while the meeting window is open. */
export const MAX_AUTO_TRIES = 3;
export const RETRY_MS = 60_000;
/** A bot that has not been let in this long after the planned end gives up. */
export const GRACE_MS = 15 * 60_000;

export const NT_STATES = ["requested", "lobby", "in_call", "left", "failed", "removed", "skipped"] as const;
export type NtState = (typeof NT_STATES)[number];
/** What is stored under meetings.options.nt. */
export type Nt = {
  state: NtState;
  /** The bot service's handle for this call. */
  ref?: { platform: string; nativeId: string; audioId?: number };
  since: string;
  /** Join tries so far. A person's Retry starts again from 0. */
  attempts: number;
  error?: string;
  /** When the notice (the bot's name in the call) was sent: the PBS record that the people in the call were told. */
  announcedAt?: string;
  name?: string;
  /** The notetaker is this meeting's recorder (it took the meeting from "scheduled"). */
  capture?: boolean;
  /** Call speaker name -> transcript label (speaker_1 ...). */
  speakers?: Record<string, string>;
  /** Transcript lines up to this start (ms, the bot session's clock) are saved. */
  cursorMs?: number;
  /** The bot session's clock 0 on the meeting's recording clock (non-zero after a Retry mid-meeting). */
  offsetMs?: number;
  /** The first time the service did not answer a "leave". */
  leavingSince?: string;
  /**
   * No live transcript: the calls whose sound the bot service still holds. PBS takes each one over once the bot has left,
   * transcribes it like any recording and has the service delete it (`stored`: taken, or not wanted; only the delete is left).
   */
  audio?: { id: number; offsetMs: number; askedAt?: string; stored?: boolean }[];
  /** Do not try again before this time. */
  retryAt?: string;
};

export const STATE_LABEL: Record<NtState, string> = {
  requested: "Joining the call",
  lobby: "Waiting to be let in",
  in_call: "In the call",
  left: "Left the call",
  failed: "Couldn't join",
  removed: "Removed",
  skipped: "Not joining",
};

/** The bot's lines are asked again from this far behind the newest one: a long line is finished after a shorter one that began later. */
export const LOOKBACK_MS = 5 * 60_000;
/** After the bot has left, its sound is waited for this long (below service.ts PIECES_GRACE_MS, when the recording closes). */
export const AUDIO_WAIT_MS = 25 * 60_000;
/** A bot that can't be told to leave is asked again for this long. */
export const LEAVE_FOR_MS = 60 * 60_000;

/** PBS's own notetaker is set up on this server. */
export const ownBot = (env: Record<string, string | undefined> = process.env) => Boolean(env.NOTETAKER_URL?.trim() && env.NOTETAKER_TOKEN?.trim());
/** The video platforms the bot service can join: PBS's own only Google Meet. With Vexa Zoom needs the Zoom Meeting SDK app; Jitsi is join-only proven upstream. */
export type BotPlatforms = { google_meet: true; teams: boolean; zoom: boolean; jitsi: boolean };
export const botPlatforms = (env: Record<string, string | undefined> = process.env): BotPlatforms => ownBot(env) ? { google_meet: true, teams: false, zoom: false, jitsi: false } : ({ google_meet: true, teams: true, zoom: env.VEXA_ZOOM === "1", jitsi: env.VEXA_JITSI === "1" });
/** The bot service is set up on this server (NOTETAKER_URL, or VEXA_API_URL). Without it the scheduler does nothing. */
export const botConfigured = (env: Record<string, string | undefined> = process.env) => ownBot(env) || Boolean(env.VEXA_API_URL?.trim());
export const canJoin = (platform: string, p: BotPlatforms = botPlatforms()) => Boolean((p as Record<string, boolean>)[platform]);

export const readNt = (options: unknown): Nt | null => {
  const nt = (options as { nt?: Nt } | null)?.nt;
  return nt && (NT_STATES as readonly string[]).includes(nt.state) ? nt : null;
};

/** The meeting's switch: its own choice, else "Transcribe automatically" (the owner asked for it), else the organisation's. */
export const notetakerWanted = (options: unknown, settings: Pick<MeetingSettings, "notetakerEnabled">) => {
  const o = options as { notetaker?: unknown; autoTranscribe?: unknown } | null;
  if (typeof o?.notetaker === "boolean") return o.notetaker;
  return o?.autoTranscribe === true ? true : settings.notetakerEnabled;
};

/** Browser fallback: how long after the start the owner's open tab waits for the bot before it records the microphone itself. */
export const BOT_WAIT_MS = 60_000;
/** The microphone notice shows this long before an automatic start. */
export const MIC_NOTICE_LEAD_MS = 10 * 60_000;

/**
 * The owner's open PBS tab starts the microphone by itself (no click) when the meeting is set to transcribe automatically,
 * its start time has come, and no bot is expected to take it: no bot service or switch off, or the bot had BOT_WAIT_MS and still
 * has not joined (a failed bot does not need the wait). The meeting is still "scheduled" here, so nobody records it yet.
 */
export function autoStartDue(now: Date, m: DueInput, settings: Pick<MeetingSettings, "notetakerEnabled">, bot: { configured: boolean; platforms?: BotPlatforms } = { configured: botConfigured() }): boolean {
  if (m.status !== "scheduled" || (m.options as { autoTranscribe?: unknown } | null)?.autoTranscribe !== true) return false;
  const late = now.getTime() - m.heldAt.getTime();
  if (late < 0) return false;
  const nt = readNt(m.options);
  const botExpected = bot.configured && !noBotReason(m, settings, bot.platforms) && !(nt?.state === "failed" && nt.attempts >= MAX_AUTO_TRIES);
  return botExpected ? late >= BOT_WAIT_MS : true;
}

export type DueInput = { status: string; mode: string; platform: string; joinUrl: string | null; heldAt: Date; scheduledEnd: Date | null; options: unknown };
/** Why a meeting gets no bot (null: it gets one). In-person, phone and link-less meetings never do. */
export function noBotReason(m: DueInput, settings: Pick<MeetingSettings, "notetakerEnabled">, platforms: BotPlatforms = botPlatforms()): string | null {
  if (m.mode !== "online") return "In-person and phone meetings never get a notetaker.";
  if (!m.joinUrl) return "There is no video link to join.";
  if (!notetakerWanted(m.options, settings)) return "The notetaker is off for this meeting.";
  if (!canJoin(m.platform, platforms)) return "The notetaker can't join this kind of link yet.";
  return null;
}

export const endOf = (m: Pick<DueInput, "heldAt" | "scheduledEnd">) => m.scheduledEnd ?? new Date(m.heldAt.getTime() + DEFAULT_LENGTH_MS);

/** Time to send the bot (first time, or an automatic retry). */
export function dueForDispatch(now: Date, m: DueInput, settings: Pick<MeetingSettings, "notetakerEnabled">, platforms?: BotPlatforms): boolean {
  if (m.status !== "scheduled" || noBotReason(m, settings, platforms)) return false;
  if (now.getTime() < m.heldAt.getTime() - LEAD_MS || now.getTime() >= endOf(m).getTime()) return false;
  const nt = readNt(m.options);
  if (!nt) return true;
  return nt.state === "failed" && nt.attempts < MAX_AUTO_TRIES && (!nt.retryAt || Date.parse(nt.retryAt) <= now.getTime());
}

/** The bot is still waiting or in the call long after the meeting should be over. */
export const overdue = (now: Date, m: Pick<DueInput, "heldAt" | "scheduledEnd">) => now.getTime() > endOf(m).getTime() + GRACE_MS;

/** The shape the meeting page gets. */
export type NotetakerView = { enabled: boolean; eligible: boolean; reason: string | null; name: string; state: NtState | null; label: string | null; error: string | null; announcedAt: string | null; canRetry: boolean; canRemove: boolean; /** The bot is this meeting's recorder (no browser is capturing). */ captures: boolean };

export function notetakerView(m: DueInput, settings: Pick<MeetingSettings, "notetakerEnabled" | "notetakerName">, platforms?: BotPlatforms): NotetakerView {
  const nt = readNt(m.options);
  const over = !["scheduled", "recording", "paused"].includes(m.status);
  const reason = noBotReason(m, settings, platforms);
  return {
    enabled: notetakerWanted(m.options, settings),
    eligible: m.mode === "online" && Boolean(m.joinUrl),
    reason: nt ? null : reason,
    name: nt?.name ?? settings.notetakerName,
    state: nt?.state ?? null,
    label: nt ? STATE_LABEL[nt.state] : null,
    error: nt?.error ?? null,
    announcedAt: nt?.announcedAt ?? null,
    canRetry: !over && (!nt || ["failed", "left", "removed", "skipped"].includes(nt.state)) && m.mode === "online" && Boolean(m.joinUrl),
    canRemove: Boolean(nt && ["requested", "lobby", "in_call"].includes(nt.state)),
    captures: Boolean(nt?.capture),
  };
}

/** The consent record kept on a meeting the notetaker recorded (the bot's name in the call is the notice). */
export const botConsentText = (name: string) => `${name} joined the call as a visible participant. Its name in the participant list or its message in the call's chat told everyone who was there that the meeting is being recorded and transcribed.`;

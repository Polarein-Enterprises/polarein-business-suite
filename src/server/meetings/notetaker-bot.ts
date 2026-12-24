/*
 * 7.3 MT-23: the one seam to the bot service. PBS only needs four things from it: send a bot to a link, ask how it is
 * doing (with the lines it has heard), and tell it to leave. The default is PBS's own notetaker (server/notetaker, NOTETAKER_URL):
 * it joins Google Meet, records, and tells who spoke and what was written in the chat. Without NOTETAKER_URL and with VEXA_API_URL
 * it is a self-hosted Vexa (Apache-2.0, github.com/Vexa-ai/vexa) driven over its REST API; Vexa's own speech requests go to PBS's
 * Whisper (server/stt/bot-stt.ts), so the transcriber stays PBS's. Without a live transcript (capture-rules.ts) the bot only records: PBS takes the sound
 * over after the call, transcribes it like any other recording and has the service delete it. Tests use a fake adapter; nothing here is called without one of the two.
 * Env: NOTETAKER_URL, NOTETAKER_TOKEN; VEXA_API_URL (the gateway, e.g. http://127.0.0.1:18056), VEXA_API_KEY, VEXA_ZOOM=1 / VEXA_JITSI=1 (platforms the
 * deployment can join; see botPlatforms).
 */
import type { NamedTurn } from "../../lib/meetings/call-names";
import { liveTranscriptOn } from "../../lib/meetings/capture-rules";
import { ownBot } from "../../lib/meetings/notetaker";

export type BotJoin = { meetingUrl: string; platform: string; name: string; language: "en" | "hi" | "hinglish" };
/** audioId: the service records this call (no live transcript); its sound is asked for with it afterwards. */
export type BotRef = { platform: string; nativeId: string; audioId?: number };
export type BotStatus = { state: "joining" | "lobby" | "active" | "left" | "failed"; reason?: string };
export type BotLine = { speaker: string; text: string; startMs: number; endMs: number; language?: string };
/** Something written in the call's chat (`at`: wall clock, ms). */
export type BotChat = { name: string; text: string; at: number };
export type BotPoll = { bot: BotStatus; lines: BotLine[] };

export class BotUnavailable extends Error {}

export interface BotAdapter {
  join(j: BotJoin): Promise<BotRef>;
  poll(ref: BotRef, afterMs: number, botName: string): Promise<BotPoll>;
  leave(ref: BotRef): Promise<void>;
  /** The sound of a call the bot has left; null: not there (yet). `unfinished` takes one the bot never closed (it crashed). */
  audio?(audioId: number, unfinished: boolean): Promise<ReadableStream<Uint8Array> | null>;
  /** Who spoke when in that call, by the names it showed (wall clock). */
  spoke?(audioId: number, botName: string): Promise<NamedTurn[]>;
  /** What was written in that call's chat. */
  chat?(audioId: number): Promise<BotChat[]>;
  /** Deletes what the service recorded of that call. Throws when it couldn't. */
  forgetAudio?(audioId: number): Promise<void>;
}

const VEXA_PLATFORM: Record<string, string> = { google_meet: "google_meet", teams: "teams", zoom: "zoom", jitsi: "jitsi" };
const LANG: Record<BotJoin["language"], string> = { en: "en", hi: "hi", hinglish: "auto" };

/** Vexa's meeting status -> ours. */
export function mapVexaStatus(status: string | undefined, data: Record<string, unknown> | undefined): BotStatus {
  switch (status) {
    case "active":
      return { state: "active" };
    case "awaiting_admission":
      return { state: "lobby" };
    case "stopping":
    case "completed":
      return { state: "left" };
    case "needs_help":
      return { state: "failed", reason: "The bot needs someone to help it past a sign-in or a check." };
    case "failed": {
      const why = (data?.error_details ?? data?.last_error ?? data?.failure_reason ?? data?.reason) as unknown;
      return { state: "failed", reason: (typeof why === "string" ? why : why ? JSON.stringify(why) : "The bot couldn't join the call.").slice(0, 300) };
    }
    default:
      return { state: "joining" };
  }
}

/** Vexa transcript segments -> lines; only confirmed ones, the bot's own and chat lines left out. */
export function vexaLines(segments: unknown, botName: string): BotLine[] {
  if (!Array.isArray(segments)) return [];
  return segments.flatMap((s: Record<string, unknown>) => {
    const text = typeof s.text === "string" ? s.text.trim() : "";
    const speaker = typeof s.speaker === "string" ? s.speaker.trim() : "";
    if (!text || s.completed === false || s.source === "chat" || speaker === botName) return [];
    const start = Number(s.start), end = Number(s.end);
    if (!Number.isFinite(start)) return [];
    return [{ speaker, text, startMs: Math.round(start * 1000), endMs: Math.round((Number.isFinite(end) ? end : start) * 1000), language: typeof s.language === "string" ? s.language : undefined }];
  });
}

export function vexaAdapter(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): BotAdapter {
  const base = env.VEXA_API_URL?.replace(/\/+$/, "");
  const call = async (method: string, path: string, body?: unknown) => {
    if (!base) throw new BotUnavailable("The notetaker service isn't set up on this server. Ask an Admin (docs/meetings/ADMIN.md, Polarein Notetaker).");
    let r: Response;
    try {
      r = await f(`${base}${path}`, { method, headers: { "X-API-Key": env.VEXA_API_KEY ?? "", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new BotUnavailable("The notetaker service doesn't answer. Is it running?");
    }
    return r;
  };
  const recordingsOf = async (audioId: number) => {
    const r = await call("GET", `/recordings?meeting_id=${audioId}`);
    if (!r.ok) throw new Error(`The notetaker service answered ${r.status}.`);
    return ((await r.json()) as { recordings?: { id: number; status?: string }[] }).recordings ?? [];
  };
  return {
    async join(j) {
      const platform = VEXA_PLATFORM[j.platform];
      if (!platform) throw new BotUnavailable("The notetaker can't join this kind of link.");
      const live = liveTranscriptOn(env);
      // Vexa works out the call's id from the link; it comes back on the meeting record. It only follows who speaks while
      // it transcribes, so that is always on: without a live transcript PBS's speech door answers with a placeholder (bot-stt.ts).
      const r = await call("POST", "/bots", { platform, meeting_url: j.meetingUrl, bot_name: j.name, language: LANG[j.language], transcribe_enabled: true, recording_enabled: !live });
      const body = (await r.json().catch(() => ({}))) as { id?: number; native_meeting_id?: string; platform?: string; detail?: unknown };
      if (r.status === 409) throw new Error("A notetaker is already in this call.");
      if (!r.ok || !body.native_meeting_id) throw new Error(`The notetaker service refused the join (${r.status}${typeof body.detail === "string" ? `: ${body.detail.slice(0, 160)}` : ""}).`);
      return { platform: body.platform ?? platform, nativeId: body.native_meeting_id, ...(!live && typeof body.id === "number" ? { audioId: body.id } : {}) };
    },
    async poll(ref, afterMs, botName) {
      const r = await call("GET", `/transcripts/${encodeURIComponent(ref.platform)}/${encodeURIComponent(ref.nativeId)}`);
      if (r.status === 404) return { bot: { state: "joining" }, lines: [] };
      if (!r.ok) throw new Error(`The notetaker service answered ${r.status}.`);
      const m = (await r.json()) as { status?: string; data?: Record<string, unknown>; segments?: unknown };
      return { bot: mapVexaStatus(m.status, m.data), lines: vexaLines(m.segments, botName).filter((l) => l.startMs >= afterMs) };
    },
    async leave(ref) {
      const r = await call("DELETE", `/bots/${encodeURIComponent(ref.platform)}/${encodeURIComponent(ref.nativeId)}`);
      if (!r.ok && r.status !== 404 && r.status !== 409) throw new Error(`The notetaker service answered ${r.status}.`);
    },
    async audio(audioId, unfinished) {
      const rec = (await recordingsOf(audioId)).find((x) => unfinished || x.status === "completed");
      if (!rec) return null;
      const master = await call("GET", `/recordings/${rec.id}/master?type=audio`); // joins the pieces the bot sent
      const url = master.ok ? ((await master.json()) as { raw_url?: string | null }).raw_url : null;
      if (!base || !url?.startsWith("/recordings/")) return null;
      // Hours of sound take longer than call()'s limit.
      const r = await f(`${base}${url}`, { headers: { "X-API-Key": env.VEXA_API_KEY ?? "" }, signal: AbortSignal.timeout(10 * 60_000) });
      return r.ok ? r.body : null;
    },
    async spoke(audioId, botName) {
      const r = await call("GET", `/transcripts/by-id/${audioId}`);
      if (!r.ok) throw new Error(`The notetaker service answered ${r.status}.`);
      const segments = ((await r.json()) as { segments?: { source?: string }[] }).segments;
      // "provisional-cluster-id": the service knows that someone spoke, not who.
      return vexaLines(Array.isArray(segments) ? segments.filter((s) => s.source !== "provisional-cluster-id") : [], botName)
        .filter((l) => l.speaker && l.startMs > 1e12)
        .map((l) => ({ startMs: l.startMs, endMs: l.endMs, name: l.speaker.slice(0, 80) }));
    },
    async forgetAudio(audioId) {
      for (const rec of await recordingsOf(audioId)) {
        const r = await call("DELETE", `/recordings/${rec.id}`);
        if (!r.ok && r.status !== 404) throw new Error(`The notetaker service answered ${r.status}.`);
      }
    },
  };
}

/** PBS's own notetaker (server/notetaker/run.ts). */
export function pbsAdapter(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): BotAdapter {
  const base = env.NOTETAKER_URL?.trim().replace(/\/+$/, "");
  const call = async (method: string, path: string, body?: unknown, ms = 20_000) => {
    let r: Response;
    try {
      r = await f(`${base}${path}`, { method, headers: { authorization: `Bearer ${env.NOTETAKER_TOKEN ?? ""}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms) });
    } catch {
      throw new BotUnavailable("The notetaker service doesn't answer. Is it running?");
    }
    if (r.status === 401) throw new BotUnavailable("The notetaker service doesn't accept PBS's NOTETAKER_TOKEN.");
    return r;
  };
  const ok = (r: Response) => {
    if (!r.ok && r.status !== 404) throw new Error(`The notetaker service answered ${r.status}.`);
    return r.ok ? r : null;
  };
  const heard = async (audioId: number) => ((await ok(await call("GET", `/calls/${audioId}/events`))?.json()) ?? {}) as { spoke?: NamedTurn[]; chat?: BotChat[] };
  return {
    async join(j) {
      if (j.platform !== "google_meet") throw new BotUnavailable("The notetaker can only join Google Meet for now.");
      const r = await call("POST", "/calls", { url: j.meetingUrl, name: j.name, notice: `${j.name} is recording this call to write the notes.` });
      const b = (await r.json().catch(() => ({}))) as { id?: number; error?: string };
      if (!r.ok || typeof b.id !== "number") throw new Error(b.error?.slice(0, 200) ?? `The notetaker service refused the join (${r.status}).`);
      return { platform: j.platform, nativeId: String(b.id), audioId: b.id };
    },
    async poll(ref) {
      const r = ok(await call("GET", `/calls/${encodeURIComponent(ref.nativeId)}`));
      // A call the service knows nothing about (its folder is gone) will not come back.
      return { bot: r ? ((await r.json()) as BotStatus) : { state: "failed", reason: "The notetaker lost this call." }, lines: [] };
    },
    async leave(ref) {
      ok(await call("POST", `/calls/${encodeURIComponent(ref.nativeId)}`));
    },
    async audio(audioId, unfinished) {
      const r = await call("GET", `/calls/${audioId}/audio${unfinished ? "?sofar" : ""}`, undefined, 10 * 60_000);
      return r.status === 409 ? null : (ok(r)?.body ?? null);
    },
    spoke: async (audioId) => (await heard(audioId)).spoke ?? [],
    chat: async (audioId) => (await heard(audioId)).chat ?? [],
    async forgetAudio(audioId) {
      ok(await call("DELETE", `/calls/${audioId}`));
    },
  };
}

let current: BotAdapter | null = null;
export const botAdapter = (): BotAdapter => (current ??= ownBot() ? pbsAdapter() : vexaAdapter());
/** Tests (and a different bot service) swap the adapter. */
export const setBotAdapter = (a: BotAdapter | null) => void (current = a);

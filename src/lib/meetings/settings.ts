/*
 * 7.3 firm-wide meeting rules, kept in workspaces.settings under "meetings" (v2: no meeting_settings table).
 * Pure: the Settings page, the server and the collab worker read them the same way.
 */
import { z } from "zod";
import { PLATFORM_IDS } from "../integrations";

export const RETENTION_DAYS = [7, 14, 30, 60, 90, 180, 365] as const;
export const DEFAULT_CONSENT =
  "This meeting will be recorded and turned into a transcript and notes. Please tell everyone who is here or on the call. The audio is kept for {days} days and then deleted once the owner or an Admin confirms. The transcript and notes are kept.";
export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const STT_PROVIDERS = ["whisper", "dev-fake"] as const;
export type SttProviderId = (typeof STT_PROVIDERS)[number];
export const LANGUAGE_LABEL = { en: "English", hi: "Hindi", hinglish: "Automatic (English, Hindi or both)" } as const;

export const meetingSettingsSchema = z.object({
  sttProvider: z.enum(STT_PROVIDERS).nullable(),
  defaultLanguage: z.enum(["en", "hi", "hinglish"]),
  summaryLanguage: z.enum(["english", "spoken"]),
  summaryModel: z.string().trim().min(3).max(80).regex(/^[a-z0-9.\-_]+$/i, "Use a Claude model id like claude-sonnet-5-5."),
  audioRetentionDays: z.number().refine((d) => (RETENTION_DAYS as readonly number[]).includes(d), "Pick 7, 14, 30, 60, 90, 180 or 365 days."),
  audioReminderDays: z.number().int().min(1).max(30),
  consentText: z.string().trim().min(20, "The notice needs at least 20 characters.").max(1000),
  consentVersion: z.number().int().min(1),
  maxMeetingMinutes: z.number().int().min(30).max(360),
  maxUploadMb: z.number().int().min(50).max(2000),
  /** The video platform "New meeting" uses until a person picks another (it remembers their last choice). */
  defaultPlatform: z.enum(PLATFORM_IDS),
  /** MT-19: lets members ask questions across past meetings. */
  askEnabled: z.boolean(),
  /** MT-23: Polarein Notetaker joins scheduled online meetings (a meeting can switch it off). */
  notetakerEnabled: z.boolean(),
  /** The bot's name in the call: the notice the people there see. */
  notetakerName: z.string().trim().min(2, "The name needs at least 2 characters.").max(60, "The name can be at most 60 characters."),
});
export type MeetingSettings = z.infer<typeof meetingSettingsSchema>;

export const MEETING_DEFAULTS: MeetingSettings = {
  sttProvider: null,
  defaultLanguage: "hinglish", // the speech service detects the language
  summaryLanguage: "english",
  summaryModel: DEFAULT_MODEL,
  audioRetentionDays: 30,
  audioReminderDays: 7,
  consentText: DEFAULT_CONSENT,
  consentVersion: 1,
  maxMeetingMinutes: 240,
  maxUploadMb: 500,
  defaultPlatform: "google_meet",
  askEnabled: true,
  notetakerEnabled: false, // off until an admin turns it on (and the bot service is set up)
  notetakerName: "Polarein Notetaker",
};

/** The workspace's meeting settings, each bad or missing key falling back to its default. */
export function readMeetingSettings(wsSettings: unknown): MeetingSettings {
  const raw = (wsSettings && typeof wsSettings === "object" ? (wsSettings as Record<string, unknown>).meetings : null) ?? {};
  const out = { ...MEETING_DEFAULTS } as Record<string, unknown>;
  for (const [k, schema] of Object.entries(meetingSettingsSchema.shape)) {
    const v = (raw as Record<string, unknown>)[k];
    if (v !== undefined && schema.safeParse(v).success) out[k] = v;
  }
  return out as MeetingSettings;
}

/** Applies an admin's patch; a changed consent text bumps its version (meetings keep the text they showed). */
export function patchMeetingSettings(current: MeetingSettings, patch: Partial<MeetingSettings>): MeetingSettings {
  const next = meetingSettingsSchema.parse({ ...current, ...patch, consentVersion: current.consentVersion });
  if (next.consentText !== current.consentText) next.consentVersion = current.consentVersion + 1;
  return next;
}

/** The notice as shown at Start, with {days} filled in. */
export const consentFor = (s: Pick<MeetingSettings, "consentText" | "audioRetentionDays">) => s.consentText.replaceAll("{days}", String(s.audioRetentionDays));

/**
 * The speech engine new meetings use. Local Whisper is the only real engine, so the saved choice only matters for
 * the test-only dev-fake (development with PBS_STT_FAKE=1). null: Start and Upload are off.
 */
export function effectiveProvider(s: Pick<MeetingSettings, "sttProvider">, configured: readonly SttProviderId[]): SttProviderId | null {
  if (s.sttProvider && configured.includes(s.sttProvider)) return s.sttProvider;
  return configured[0] ?? null;
}
export const NO_PROVIDER = "Local transcription isn't set up on this server. Ask an Admin to run scripts/setup-transcription.sh";
export const NO_AI_KEY = "Add your Anthropic key in Settings ▸ Keys & connections (an admin can) to get summaries.";

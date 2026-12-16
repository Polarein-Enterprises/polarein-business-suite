/*
 * 7.3 phase B: the keys and connections PBS can hold, as data. Pure: the settings screen, the server lookup
 * (src/server/integrations.ts) and the tests share it. Secret fields are sealed at rest and never sent to the browser.
 */
export type FieldDef = { key: string; label: string; secret: boolean; env?: string; hint?: string; placeholder?: string; /** Not needed for the provider to count as set up. */ optional?: boolean };
export type ProviderDef = { id: string; label: string; group: "ai" | "speech" | "video" | "other"; blurb: string; usedBy: string; fields: FieldDef[]; connectable?: boolean; testable: boolean };

export const PROVIDERS: ProviderDef[] = [
  { id: "anthropic", label: "AI notes (Anthropic)", group: "ai", blurb: "Writes summaries, enhanced notes and action items.", usedBy: "Summaries, enhanced notes", fields: [{ key: "apiKey", label: "API key", secret: true, env: "ANTHROPIC_API_KEY", placeholder: "sk-ant-…" }], testable: true },
  { id: "deepgram", label: "Transcription: Deepgram", group: "speech", blurb: "Live and uploaded transcripts.", usedBy: "Transcripts", fields: [{ key: "apiKey", label: "API key", secret: true, env: "DEEPGRAM_API_KEY" }], testable: true },
  { id: "sarvam", label: "Transcription: Sarvam", group: "speech", blurb: "Indian-language live and uploaded transcripts.", usedBy: "Transcripts", fields: [{ key: "apiKey", label: "API key", secret: true, env: "SARVAM_API_KEY" }], testable: true },
  {
    id: "google",
    label: "Google Meet and Calendar",
    group: "video",
    blurb: "An OAuth client from Google Cloud Console. Each person then connects their own Google account.",
    usedBy: "Google Meet links",
    fields: [
      { key: "clientId", label: "OAuth client ID", secret: false, env: "GOOGLE_CLIENT_ID" },
      { key: "clientSecret", label: "OAuth client secret", secret: true, env: "GOOGLE_CLIENT_SECRET" },
    ],
    connectable: true,
    testable: true,
  },
  {
    id: "zoom",
    label: "Zoom",
    group: "video",
    blurb: "A Server-to-Server OAuth app from the Zoom Marketplace. Creates meetings for people whose email is a user in your Zoom account.",
    usedBy: "Zoom links",
    fields: [
      { key: "accountId", label: "Account ID", secret: false, env: "ZOOM_ACCOUNT_ID" },
      { key: "clientId", label: "Client ID", secret: false, env: "ZOOM_CLIENT_ID" },
      { key: "clientSecret", label: "Client secret", secret: true, env: "ZOOM_CLIENT_SECRET" },
    ],
    testable: true,
  },
  {
    id: "microsoft",
    label: "Microsoft Teams",
    group: "video",
    blurb: "A Microsoft Entra app registration with the OnlineMeetings.ReadWrite.All application permission. Creates meetings for people whose email is a user in your tenant.",
    usedBy: "Teams links",
    fields: [
      { key: "tenantId", label: "Tenant ID", secret: false, env: "MS_TENANT_ID" },
      { key: "clientId", label: "Client ID", secret: false, env: "MS_CLIENT_ID" },
      { key: "clientSecret", label: "Client secret", secret: true, env: "MS_CLIENT_SECRET" },
    ],
    testable: true,
  },
  {
    id: "webex",
    label: "Webex",
    group: "video",
    blurb: "A Webex integration (developer.webex.com, My Webex Apps) with the scopes meeting:schedules_read and meeting:schedules_write. Each person then connects their own Webex account.",
    usedBy: "Webex links",
    fields: [
      { key: "clientId", label: "Client ID", secret: false, env: "WEBEX_CLIENT_ID" },
      { key: "clientSecret", label: "Client secret", secret: true, env: "WEBEX_CLIENT_SECRET" },
    ],
    connectable: true,
    testable: true,
  },
  {
    id: "jitsi",
    label: "Jitsi",
    group: "video",
    blurb: "Always available with no key. Leave empty to use meet.jit.si, or point at your own Jitsi server. Self-hosted servers with token login also need the app ID and secret.",
    usedBy: "Jitsi links",
    fields: [
      { key: "baseUrl", label: "Server address", secret: false, env: "JITSI_BASE_URL", placeholder: "https://meet.jit.si", optional: true },
      { key: "appId", label: "JWT app ID (self-hosted)", secret: false, env: "JITSI_APP_ID", optional: true },
      { key: "appSecret", label: "JWT app secret (self-hosted)", secret: true, env: "JITSI_APP_SECRET", optional: true },
    ],
    testable: true,
  },
  { id: "other", label: "Other link", group: "video", blurb: "Paste any meeting link (Whereby, BlueJeans, a phone bridge page, anything that opens in a browser). PBS stores it as the join link. There is nothing to set up; this switch only turns it on or off.", usedBy: "Pasted links", fields: [], testable: false },
  { id: "voice_embed", label: "Voice profiles", group: "other", blurb: "The speaker-embedding service address.", usedBy: "Voice profiles", fields: [{ key: "url", label: "Service address", secret: false, env: "VOICE_EMBED_URL", placeholder: "http://localhost:8000" }], testable: true },
];
export const providerDef = (id: string) => PROVIDERS.find((p) => p.id === id);

/** "••••abcd" from the last 4 characters; never the value for anything shorter (the hint would give it away). */
export const hintOf = (v: string) => (v.length >= 8 ? v.slice(-4) : "");
export const maskedHint = (hint: string | null | undefined) => (hint ? `••••${hint}` : "••••");

/* Meeting platforms (the New meeting dropdown) ---------------------------------------------------------------- */
export const PLATFORM_IDS = ["jitsi", "google_meet", "zoom", "teams", "webex", "other"] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];
export const PLATFORM_LABEL: Record<PlatformId | "none", string> = { jitsi: "Jitsi", google_meet: "Google Meet", zoom: "Zoom", teams: "Microsoft Teams", webex: "Webex", other: "Other link", none: "No video link" };
export const isPlatform = (v: unknown): v is PlatformId => typeof v === "string" && (PLATFORM_IDS as readonly string[]).includes(v);

/** A Jitsi room name nobody can guess: 18 random lowercase letters and digits. */
export function jitsiRoom(bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(18))): string {
  const A = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(bytes, (b) => A[b % A.length]).join("");
}
export function jitsiUrl(base: string | null | undefined, room = jitsiRoom()): string {
  let b = (base ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(b)) b = "https://meet.jit.si";
  return `${b}/${room}`;
}

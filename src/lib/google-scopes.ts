/*
 * Google permissions PBS asks for, as named sets, and what a person's granted scopes switch on (7.5 GW-2, GW-14).
 * Pure: no server imports, so the Connected apps page can use it. The browser never chooses scopes: /api/connections/google
 * takes one of these set names and the server maps it here.
 */
export const MEET_SPACE_SCOPE = "https://www.googleapis.com/auth/meetings.space.created";
/** Full Calendar scope (7.4 decision Q1). */
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const DRIVE_READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_FULL_SCOPE = "https://www.googleapis.com/auth/drive";

/** One click, one Google screen: Meet, Calendar, Gmail send and Drive (decisions 21 and 22 Dec 2026). */
export const CONNECT_SCOPES = ["openid", "email", CALENDAR_SCOPE, MEET_SPACE_SCOPE, GMAIL_SEND_SCOPE, DRIVE_FULL_SCOPE];
export const SCOPE_SETS = {
  connect: CONNECT_SCOPES,
  drive_view: [DRIVE_READ_SCOPE],
  drive_save: [DRIVE_FULL_SCOPE],
} as const;
export type ScopeSet = keyof typeof SCOPE_SETS;
export const isScopeSet = (v: unknown): v is ScopeSet => typeof v === "string" && Object.prototype.hasOwnProperty.call(SCOPE_SETS, v);

export type GoogleCaps = { driveRead: boolean; driveWrite: boolean; calendar: boolean; meet: boolean; gmail: boolean };
/** `drive` includes everything `drive.readonly` does, so full Drive also switches on viewing. */
export function googleCaps(scopes: readonly string[]): GoogleCaps {
  const has = (s: string) => scopes.includes(s);
  return { driveRead: has(DRIVE_READ_SCOPE) || has(DRIVE_FULL_SCOPE), driveWrite: has(DRIVE_FULL_SCOPE), calendar: has(CALENDAR_SCOPE), meet: has(MEET_SPACE_SCOPE), gmail: has(GMAIL_SEND_SCOPE) };
}

export type GoogleFeature = { id: "gmail" | "calendar" | "meet" | "drive"; on: boolean; /** Why it is off, in a few words. */ reason: string | null };
/** One row per Google feature for the Connected apps page. */
export function googleFeatures(caps: GoogleCaps | null): GoogleFeature[] {
  const off = (c: boolean | undefined, why: string) => (c ? null : why);
  return [
    { id: "gmail", on: !!caps?.gmail, reason: off(caps?.gmail, caps ? "Send permission not granted. Reconnect" : "Not connected") },
    { id: "calendar", on: !!caps?.calendar, reason: off(caps?.calendar, caps ? "Calendar permission not granted. Reconnect" : "Not connected") },
    { id: "meet", on: !!caps?.meet, reason: off(caps?.meet, caps ? "Meet permission not granted. Reconnect" : "Not connected") },
    { id: "drive", on: !!caps?.driveRead, reason: off(caps?.driveRead, caps ? "Drive not allowed yet" : "Not connected") },
  ];
}

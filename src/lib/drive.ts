/*
 * Pure Drive helpers shared by the server and the picker (7.5): item shapes, preview kinds from a MIME type, Google addresses
 * parsed without any network call, and the escaping for Drive search text. No server imports.
 */
export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

export type DrivePreview = "doc" | "sheet" | "slides" | "form" | "image" | "pdf" | "video" | "audio" | "office" | "folder" | "other";

/** How the app shows a file, from Google's type (GW-6 logic 2). */
export function previewKindOf(mime: string): DrivePreview {
  if (mime === FOLDER_MIME) return "folder";
  if (mime === "application/vnd.google-apps.document") return "doc";
  if (mime === "application/vnd.google-apps.spreadsheet") return "sheet";
  if (mime === "application/vnd.google-apps.presentation") return "slides";
  if (mime === "application/vnd.google-apps.form") return "form";
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (/^application\/(msword|vnd\.openxmlformats-officedocument\.(wordprocessingml|spreadsheetml|presentationml)\.|vnd\.ms-(excel|powerpoint))/.test(mime)) return "office";
  return "other";
}
export const PREVIEW_LABEL: Record<DrivePreview, string> = { doc: "Doc", sheet: "Sheet", slides: "Slides", form: "Form", image: "Image", pdf: "PDF", video: "Video", audio: "Audio", office: "Office file", folder: "Folder", other: "File" };

/** One row in the picker or a folder listing. A shortcut is shown with its target's name and carries the target's id. */
export type DriveItem = {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  modifiedAt: string | null;
  size: number | null;
  driveId: string | null;
  /** The row is a shortcut; id and mimeType are the target's. */
  shortcut: boolean;
  /** A shortcut whose target can't be opened: shown greyed, can't be picked. */
  unavailable: boolean;
  canAddChildren: boolean;
  webViewLink: string | null;
};
export type DriveRoots = { myDrive: { id: string; name: string; canAddChildren: boolean }; sharedDrives: { id: string; name: string; canAddChildren: boolean }[]; recent: { id: string; driveId: string | null; name: string; path: string }[] };
export type DriveListing = { items: DriveItem[]; next: string | null };

/** The id of the file or folder in a Google address, or null. Never makes a network call (GW-6 logic 3). */
export function parseGoogleUrl(raw: string): { kind: "file" | "folder"; id: string; app: "doc" | "sheet" | "slides" | "form" | "drive" } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const id = "([A-Za-z0-9_-]{10,100})";
  if (u.hostname === "docs.google.com") {
    const m = new RegExp(`^/(document|spreadsheets|presentation|forms)(?:/u/\\d+)?/d/${id}(?:/|$)`).exec(u.pathname);
    if (!m) return null;
    return { kind: "file", id: m[2], app: ({ document: "doc", spreadsheets: "sheet", presentation: "slides", forms: "form" } as const)[m[1] as "document"] };
  }
  if (u.hostname === "drive.google.com") {
    const folder = new RegExp(`^/drive(?:/u/\\d+)?/folders/${id}(?:/|$)`).exec(u.pathname);
    if (folder) return { kind: "folder", id: folder[1], app: "drive" };
    const file = new RegExp(`^/file(?:/u/\\d+)?/d/${id}(?:/|$)`).exec(u.pathname);
    if (file) return { kind: "file", id: file[1], app: "drive" };
    const open = u.pathname === "/open" ? u.searchParams.get("id") : null;
    if (open && new RegExp(`^${id}$`).test(open)) return { kind: "file", id: open, app: "drive" };
  }
  return null;
}

/** A value for Drive's `name contains '...'`: backslashes and quotes escaped. */
export const escapeDriveQuery = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
/** Google ids are opaque but only ever these characters; anything else never reaches a query. */
/** The address that sends the person through Google and back to `returnTo`. The server checks the return path (safeReturn). */
export const googleConnectUrl = (o: { set?: "connect" | "drive_view" | "drive_save"; returnTo: string }) => `/api/connections/google?${new URLSearchParams({ return: o.returnTo, set: o.set ?? "connect" })}`;

export const isDriveId = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(s);

/** The address that opens a file in the right Google account (GW-6 edge case). Only https Google addresses; else null. */
export function openInGoogle(webViewLink: string | null | undefined, email: string | null | undefined): string | null {
  try {
    const u = new URL(webViewLink ?? "");
    if (u.protocol !== "https:" || !/^(drive|docs)\.google\.com$/.test(u.hostname)) return null;
    if (email) u.searchParams.set("authuser", email);
    return u.toString();
  } catch {
    return null;
  }
}

/*
 * What a viewer is shown for one linked Drive file (GW-7). The rule of the whole module: ONLY `open` carries details. Every
 * other state has the name and nothing else (no type, size, date, owner or thumbnail), so a network trace of a card the viewer
 * can't open shows nothing Google hasn't allowed. `driveCard` is the only function that builds one; src/server/google/drive-links.test.ts
 * asserts the exact keys of every state.
 */
export type DriveCardState = "open" | "no_access" | "trashed" | "not_connected" | "needs_reconnect" | "scope_missing" | "unavailable" | "external";
export type DriveCard = {
  linkId: string;
  name: string;
  state: DriveCardState;
  /** open only */
  open?: { kind: "file" | "folder"; previewKind: DrivePreview; sizeBytes: number | null; modifiedAt: string | null; canEdit: boolean; canComment: boolean; openUrl: string | null; driveFileId: string };
  /** external only (a client): Google decides whether they can open it */
  openUrl?: string | null;
  /** no_access only: this person already asked, and who was told */
  request?: { to: string | null } | null;
};
export type DriveLinkFacts = { id: string; name: string; kind: "file" | "folder"; previewKind: DrivePreview; sizeBytes: number | null; driveModifiedAt: Date | string | null; webViewLink: string; driveFileId: string };

export function driveCard(link: DriveLinkFacts, state: DriveCardState, extra: { canEdit?: boolean; canComment?: boolean; email?: string | null; requestTo?: string | null | undefined } = {}): DriveCard {
  const base = { linkId: link.id, name: link.name, state };
  if (state === "open") return { ...base, open: { kind: link.kind, previewKind: link.previewKind, sizeBytes: link.sizeBytes, modifiedAt: link.driveModifiedAt ? new Date(link.driveModifiedAt).toISOString() : null, canEdit: !!extra.canEdit, canComment: !!extra.canComment, openUrl: openInGoogle(link.webViewLink, extra.email), driveFileId: link.driveFileId } };
  if (state === "external") return { ...base, openUrl: openInGoogle(link.webViewLink, null) };
  if (state === "no_access") return { ...base, request: extra.requestTo === undefined ? null : { to: extra.requestTo } };
  return base;
}

/* Previews and media (GW-9, GW-12) ---------------------------------------------------------------------------------- */
export type DriveDisplay = "card" | "preview" | "inline";
export const PREVIEW_HEIGHT = { min: 200, max: 1200 } as const;
export const clampPreviewHeight = (n: unknown, fallback = 480) => Math.min(PREVIEW_HEIGHT.max, Math.max(PREVIEW_HEIGHT.min, Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n)) : fallback));
export const defaultPreviewHeight = (k: DrivePreview) => (k === "slides" ? 360 : 480);
/** Raster types Drive bytes may be sent inline as; everything else is shown through Google's thumbnail. */
export const DRIVE_INLINE_IMAGE = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const DRIVE_CONTENT_MAX_BYTES = 25 * 1024 * 1024;
export const isInlineImage = (mime: string) => (DRIVE_INLINE_IMAGE as readonly string[]).includes(mime.split(";")[0].trim().toLowerCase());

/** Google's own viewer address for a file (GW-9 logic 2), or null for kinds with no useful frame (folders, Forms). Only docs.google.com and drive.google.com. */
export function drivePreviewAddress(kind: DrivePreview, id: string, email?: string | null): string | null {
  if (!isDriveId(id) || kind === "folder" || kind === "form") return null;
  const base = kind === "doc" ? `https://docs.google.com/document/d/${id}/preview` : kind === "sheet" ? `https://docs.google.com/spreadsheets/d/${id}/preview` : kind === "slides" ? `https://docs.google.com/presentation/d/${id}/embed?start=false&loop=false` : `https://drive.google.com/file/d/${id}/preview`;
  const u = new URL(base);
  if (email) u.searchParams.set("authuser", email);
  return u.toString();
}

/** "Change folder" in a Drive folder block's menu (editor/menus.tsx) opens that block's picker (GW-8). */
export const CHANGE_FOLDER_EVENT = "pbs:drive-change-folder";

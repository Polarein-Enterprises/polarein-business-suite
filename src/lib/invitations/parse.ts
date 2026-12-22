/*
 * 7.8 GP-6/GP-7: the pasted invitation list and the two free-text fields. Pure; client-safe.
 * Every non-empty piece of the paste comes back as a row, good or bad.
 */
import { isInviteEmail, MAX_INVITES } from "../org-invite";
import { UNSAFE_CHARS } from "../setup/domain";

export const MAX_PASTE_CHARS = 20_000;
export const MAX_NAME = 80;
export const MAX_MESSAGE = 500;

export type RowStatus = "ok" | "duplicate" | "invalid_email" | "bad_name" | "name_too_long" | "malformed";
export type PasteRow = { input: string; status: RowStatus; email: string | null; name: string | null };
export type PasteResult = { ok: true; rows: PasteRow[] } | { ok: false; error: "too_long" | "too_many" | "empty" };

/** DB checks count characters, not UTF-16 units. */
const length = (s: string) => [...s].length;

/** Optional display name. A name with "@" or angle brackets could pass for another address in a mail. */
export function cleanName(input: unknown): { ok: true; name: string | null } | { ok: false; reason: "bad_name" | "name_too_long" } {
  if (input === null || input === undefined) return { ok: true, name: null };
  if (typeof input !== "string") return { ok: false, reason: "bad_name" };
  const name = input.trim();
  if (UNSAFE_CHARS.test(name) || /[<>@]/.test(name)) return { ok: false, reason: "bad_name" };
  if (length(name) > MAX_NAME) return { ok: false, reason: "name_too_long" };
  return { ok: true, name: name || null };
}

/** Optional personal note: line breaks and tabs stay, other hidden characters are refused. */
export function cleanMessage(input: unknown): { ok: true; message: string | null } | { ok: false; reason: "bad_message" | "message_too_long" } {
  if (input === null || input === undefined) return { ok: true, message: null };
  if (typeof input !== "string") return { ok: false, reason: "bad_message" };
  const message = input.replace(/\r\n?/g, "\n").trim();
  if (UNSAFE_CHARS.test(message.replace(/[\n\t]/g, ""))) return { ok: false, reason: "bad_message" };
  if (length(message) > MAX_MESSAGE) return { ok: false, reason: "message_too_long" };
  return { ok: true, message: message || null };
}

/** Splits one line on "," and ";" outside "quotes" and <brackets>. */
const PIECE = /(?:"[^"]*"|<[^<>]*>|[^,;"<]+|["<])+/g;

function row(input: string, rawEmail: string, rawName: string | null): PasteRow {
  const shown = input.slice(0, 320);
  const address = rawEmail.trim().replace(/^mailto:/i, "");
  // Checked before lower-casing, so a look-alike letter cannot fold into an ASCII one.
  if (!isInviteEmail(address)) return { input: shown, status: "invalid_email", email: null, name: null };
  const email = address.toLowerCase();
  const name = cleanName(rawName?.trim().replace(/^"(.*)"$/, "$1"));
  return name.ok ? { input: shown, status: "ok", email, name: name.name } : { input: shown, status: name.reason, email, name: null };
}

function pieceRows(piece: string): PasteRow[] {
  const linked = /^([^[\]<>]*)\[([^[\]]*)\]\(mailto:([^()]*)\)$/i.exec(piece); // "Name [a@b](mailto:a@b)"
  if (linked && linked[2].trim().toLowerCase() === linked[3].trim().toLowerCase()) return [row(piece, linked[3], linked[1])];
  const angle = /^((?:"[^"]*"|[^<>"])*)<([^<>]*)>$/.exec(piece); // "Name <a@b>"
  if (angle) return [row(piece, angle[2], angle[1])];
  const words = piece.split(/\s+/); // bare addresses separated by spaces
  if (words.every((w) => w.includes("@")) && !/[<>[\]"]/.test(piece)) return words.map((w) => row(w, w, null));
  return [{ input: piece.slice(0, 320), status: "malformed", email: null, name: null }];
}

/** More than 50 different rows (duplicates aside) refuses the whole paste, as the PRD's LIMIT does. */
export function parsePasteList(text: string): PasteResult {
  if (typeof text !== "string") return { ok: false, error: "empty" };
  if (text.length > MAX_PASTE_CHARS) return { ok: false, error: "too_long" };
  const rows: PasteRow[] = [];
  const seen = new Map<string, PasteRow>();
  let distinct = 0;
  for (const line of text.split(/[\r\n\u0085\u2028\u2029]+/)) {
    for (const raw of line.replace(/\t/g, " ").match(PIECE) ?? []) {
      const piece = raw.trim();
      if (!piece) continue;
      for (const r of pieceRows(piece)) {
        const first = r.status === "ok" ? seen.get(r.email!) : undefined;
        if (first) {
          first.name ??= r.name;
          r.status = "duplicate";
        } else {
          if (r.status === "ok") seen.set(r.email!, r);
          if (++distinct > MAX_INVITES) return { ok: false, error: "too_many" };
        }
        rows.push(r);
      }
    }
  }
  return rows.length ? { ok: true, rows } : { ok: false, error: "empty" };
}

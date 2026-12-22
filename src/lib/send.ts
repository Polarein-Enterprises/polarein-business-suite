/*
 * "Send / Show to someone" (Send dialog, src/components/share/SendDialog.tsx; server: src/server/send-actions.ts).
 * Pure rules shared by the dialog, the server and the tests: recipients, what each recipient gets, the email
 * template, the mail-app links, the rate limit, and plain-text snapshots of a page body.
 */
import * as Y from "yjs";
import type { LinkLevel } from "./access";

export const MAX_RECIPIENTS = 20;
export const EMAILS_PER_HOUR = 30;

/* Recipients -------------------------------------------------------------------------------------------- */

export type Person = { id: string; name: string; email: string };
export type Recipient = { kind: "member"; id: string; name: string; email: string } | { kind: "outsider"; email: string };

// Deliberately plain: local part, @, a dotted domain with a 2+ letter TLD. No quotes, spaces or IP literals.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;
export const isEmail = (s: string) => s.length <= 254 && EMAIL_RE.test(s);

/** Splits pasted text ("a@x.com, Ann <ann@y.com>; b@z.com") into tokens; "Name <email>" keeps just the email. */
export function splitAddresses(text: string): string[] {
  return text
    .split(/[,;\n]+/)
    .flatMap((part) => {
      const angle = part.match(/<([^<>]+)>/);
      return angle ? [angle[1]] : part.split(/\s+/);
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Tokens from the To field: "user:<id>" for a member picked from the list, or an email address. An address
 * that belongs to a member becomes that member (so they get the Inbox item and a page share, not a public link).
 * Duplicates collapse. Anything else is returned in `invalid`.
 */
export function parseRecipients(tokens: string[], people: Person[]): { recipients: Recipient[]; invalid: string[] } {
  const byId = new Map(people.map((p) => [p.id, p]));
  const byEmail = new Map(people.map((p) => [p.email.toLowerCase(), p]));
  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  const invalid: string[] = [];
  for (const raw of tokens) {
    const t = raw.trim();
    if (!t) continue;
    const member = t.startsWith("user:") ? byId.get(t.slice(5)) : isEmail(t) ? byEmail.get(t.toLowerCase()) : undefined;
    if (member) {
      if (!seen.has(member.email.toLowerCase())) recipients.push({ kind: "member", id: member.id, name: member.name, email: member.email });
      seen.add(member.email.toLowerCase());
    } else if (!t.startsWith("user:") && isEmail(t)) {
      if (!seen.has(t.toLowerCase())) recipients.push({ kind: "outsider", email: t });
      seen.add(t.toLowerCase());
    } else invalid.push(t);
  }
  return { recipients, invalid };
}

/* What they can do ------------------------------------------------------------------------------------- */

export const SEND_ACCESS = ["view", "comment", "edit", "link"] as const;
export type SendAccess = (typeof SEND_ACCESS)[number];
export const SEND_ACCESS_LABEL: Record<SendAccess, string> = { view: "Can view", comment: "Can comment", edit: "Can edit", link: "Just a link (they need access already)" };

/**
 * What one recipient gets for the chosen access. Members get a page share at that level (through the Share
 * popover's own invite). People outside the workspace get the page's public link at view or comment, never
 * edit: "Can edit" gives them Can comment. "Just a link" grants nothing to anyone.
 */
export function grantFor(kind: Recipient["kind"], access: SendAccess): { share: "view" | "comment" | "edit" | null; link: LinkLevel | null } {
  if (access === "link") return { share: null, link: null };
  if (kind === "member") return { share: access, link: null };
  return { share: null, link: access === "edit" ? "comment" : access };
}

/** One sentence for the dialog: what members and outside people get. */
export function accessNote(access: SendAccess, has: { members: boolean; outsiders: boolean }): string {
  if (access === "link") return has.outsiders ? "Nobody gets new access. People outside PBS can't open the link unless the page already has a public link." : "Nobody gets new access: they can open it only if they already can.";
  const word = { view: "view", comment: "view and comment on", edit: "edit" }[access];
  const out = access === "edit" ? "People outside PBS get a public link where they can comment; they never get edit." : `People outside PBS get a public link where they can ${word} it, no sign-in needed.`;
  return `Members can ${word} it from now on (a share on the page). ${out}`;
}

/* Email --------------------------------------------------------------------------------------------------- */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
/** For one header line (Subject): no line breaks, no control characters. */
export const oneLine = (s: string, max = 200) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export type Snapshot = { kind: "lines"; lines: string[] } | { kind: "table"; rows: [string, string][] } | null;

/**
 * A table row's snapshot: its title only, never its cell values (workspace-plan §2.3). A row can hold salary
 * or other restricted figures; the link carries the rest to people who can open it.
 */
export const rowSnapshot = (title: string): Snapshot => ({ kind: "lines", lines: [title || "Untitled"] });

export type EmailInput = {
  senderName: string;
  workspaceName: string;
  subject: string;
  message: string;
  /** What was sent, e.g. "Q1 plan" or "a block on Q1 plan". */
  itemLabel: string;
  url: string;
  /** E.g. "You can comment on it." */
  accessLine: string;
  snapshot: Snapshot;
};

/**
 * The email, as PBS looks: black on white for mail clients (they ignore dark styles), one column, hairlines,
 * no images. Every piece of user content is escaped; the URL is built by the server, and only http(s).
 */
/** `t`: the recipient's words, from `translator(language, "mail.send")`. Without it the email is today's English. */
export function renderEmail(e: EmailInput, t?: (key: string, values?: Record<string, string>) => string): { html: string; text: string } {
  const say = (key: string, values: Record<string, string>, english: string) => (t ? t(key, values) : english);
  const open = say("open", {}, "Open in PBS");
  const sentYou = (sender: string) => say("sentYou", { sender, item: e.itemLabel }, `${sender} sent you ${e.itemLabel}.`);
  const sentFrom = say("footer", { sender: e.senderName }, `Sent from PBS (Polarein Business Suite) by ${e.senderName}. Reply to this email to answer them.`);
  const url = /^https?:\/\//.test(e.url) ? e.url : "#";
  const p = (s: string) => escapeHtml(s).replace(/\r?\n/g, "<br>");
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  let snap = "";
  let snapText = "";
  if (e.snapshot?.kind === "lines" && e.snapshot.lines.length) {
    snap = `<div style="border-left:2px solid #d4d4d4;padding:2px 0 2px 12px;margin:0 0 20px;color:#333">${e.snapshot.lines.map((l) => `<p style="margin:0 0 6px">${p(l)}</p>`).join("")}</div>`;
    snapText = e.snapshot.lines.map((l) => `> ${l}`).join("\n") + "\n\n";
  } else if (e.snapshot?.kind === "table" && e.snapshot.rows.length) {
    snap = `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 20px;font-size:14px;width:100%">${e.snapshot.rows
      .map(([k, v]) => `<tr><td style="border-bottom:1px solid #e5e5e5;padding:6px 12px 6px 0;color:#666;white-space:nowrap;vertical-align:top">${p(k)}</td><td style="border-bottom:1px solid #e5e5e5;padding:6px 0;color:#111">${p(v) || "&nbsp;"}</td></tr>`)
      .join("")}</table>`;
    snapText = e.snapshot.rows.map(([k, v]) => `${k}: ${v}`).join("\n") + "\n\n";
  }
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(oneLine(e.subject))}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="max-width:560px;margin:0 auto;padding:32px 20px;font-family:${font};font-size:15px;line-height:1.55;color:#111">
<p style="margin:0 0 20px;font-size:13px;color:#666">${escapeHtml(e.workspaceName || "PBS")}</p>
<p style="margin:0 0 16px">${escapeHtml(sentYou("\u0000")).replace("\u0000", () => `<strong>${escapeHtml(e.senderName)}</strong>`)}</p>
${e.message.trim() ? `<p style="margin:0 0 20px;white-space:normal">${p(e.message.trim())}</p>` : ""}
${snap}
<p style="margin:0 0 8px"><a href="${escapeHtml(url)}" style="display:inline-block;border:1px solid #111;border-radius:6px;padding:8px 14px;color:#111;text-decoration:none;font-weight:600">${escapeHtml(open)}</a></p>
<p style="margin:0 0 24px;font-size:13px;color:#666">${escapeHtml(e.accessLine)} <a href="${escapeHtml(url)}" style="color:#666">${escapeHtml(url)}</a></p>
<p style="margin:0;border-top:1px solid #e5e5e5;padding-top:12px;font-size:12px;color:#999">${escapeHtml(sentFrom)}</p>
</div></body></html>`;
  const message = e.message.trim() ? `${e.message.trim()}\n\n` : "";
  const text = t
    ? t("text", { sender: e.senderName, item: e.itemLabel, message, snapshot: snapText, url, access: e.accessLine })
    : `${e.senderName} sent you ${e.itemLabel}.\n\n${message}${snapText}Open in PBS: ${url}\n${e.accessLine}\n\n-- \nSent from PBS by ${e.senderName}. Reply to this email to answer them.\n`;
  return { html, text };
}

/* Mail-app fallback --------------------------------------------------------------------------------------- */

/** A mailto: link and a Gmail compose link with the same To, subject and body. Line breaks are CRLF (RFC 6068). */
export function composeLinks({ to, subject, body }: { to: string[]; subject: string; body: string }) {
  const enc = (s: string) => encodeURIComponent(s);
  const crlf = body.replace(/\r?\n/g, "\r\n");
  const addr = to.filter(isEmail).map((a) => enc(a).replace(/%40/g, "@")).join(",");
  return {
    mailto: `mailto:${addr}?subject=${enc(subject)}&body=${enc(crlf)}`,
    gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=${addr}&su=${enc(subject)}&body=${enc(body)}`,
  };
}

/* Rate limit ---------------------------------------------------------------------------------------------- */

/** EMAILS_PER_HOUR per person: `sentLastHour` from the outbox, `wanting` this send's emails. */
export function rateLimit(sentLastHour: number, wanting: number, limit = EMAILS_PER_HOUR): { ok: boolean; left: number } {
  const left = Math.max(0, limit - sentLastHour);
  return { ok: wanting <= left, left };
}

/* Snapshots of a page body (plain Yjs, so the server reads the stored doc) -------------------------------- */

export type BodyBlock = { id: string; type: string; text: string; depth: number; level?: number };

function inlineText(el: Y.XmlElement | Y.XmlFragment): string {
  return el
    .toArray()
    .map((c) => {
      if (c instanceof Y.XmlText) return (c.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("");
      if (c instanceof Y.XmlElement) {
        if (c.nodeName === "mention") {
          const a = c.getAttributes() as Record<string, string | undefined>;
          return a.kind === "user" ? `@${a.label ?? ""}` : (a.label ?? "");
        }
        return inlineText(c);
      }
      return "";
    })
    .join("");
}

/** Every block of a BlockNote body in order (nested ones with depth), with its plain text. */
export function bodyBlocks(doc: Y.Doc): BodyBlock[] {
  const out: BodyBlock[] = [];
  const walkGroup = (group: Y.XmlElement | Y.XmlFragment, depth: number) => {
    for (const node of group.toArray()) {
      if (!(node instanceof Y.XmlElement)) continue;
      // blockGroup, and a column list's columns: containers of blocks.
      if (node.nodeName !== "blockcontainer" && node.nodeName !== "blockContainer") {
        walkGroup(node, depth);
        continue;
      }
      const id = String(node.getAttribute("id") ?? "");
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName === "blockgroup" || child.nodeName === "blockGroup") walkGroup(child, depth + 1);
        else {
          const a = child.getAttributes() as Record<string, unknown>;
          const media = typeof a.name === "string" && a.name ? `[${child.nodeName}: ${a.name}]` : "";
          const lv = Number(a.level);
          const text = /^column/i.test(child.nodeName) ? "" : inlineText(child) || media;
          out.push({ id, type: child.nodeName, text, depth, ...(Number.isFinite(lv) && lv > 0 ? { level: lv } : {}) });
          if (child.nodeName === "columnlist" || child.nodeName === "columnList") walkGroup(child, depth + 1);
        }
      }
    }
  };
  walkGroup(doc.getXmlFragment("document-store"), 0);
  return out;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The block and the blocks nested under it, as lines (at most 12 lines, 1,500 characters). */
export function blockLines(blocks: BodyBlock[], blockId: string): string[] {
  const at = blocks.findIndex((b) => b.id === blockId);
  if (at < 0) return [];
  const lines = [blocks[at].text];
  for (let i = at + 1; i < blocks.length && blocks[i].depth > blocks[at].depth; i++) lines.push(blocks[i].text);
  return capLines(lines);
}

/** The first part of a page: its first non-empty blocks. */
export const pageLines = (blocks: BodyBlock[]) => capLines(blocks.map((b) => b.text));

function capLines(lines: string[], maxLines = 12, maxChars = 1500): string[] {
  const out: string[] = [];
  let used = 0;
  for (const l of lines.map((x) => x.trim()).filter(Boolean)) {
    if (out.length >= maxLines || used >= maxChars) {
      out.push("…");
      break;
    }
    const c = clip(l, maxChars - used);
    out.push(c);
    used += c.length;
  }
  return out;
}

/** "About: ‘first words of the block’" style excerpt for subjects. */
export const excerpt = (s: string, n = 60) => clip(s.replace(/\s+/g, " ").trim(), n);

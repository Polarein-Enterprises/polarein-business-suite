/*
 * One mail transport for both processes (7.7 SN-7, SN-13): Next (preview, test email) and the collab process (alert and digest
 * loops). No "server-only" and no drizzle, so tsx can load it. It takes the organisation's own Email setting (workspaces.settings
 * .email, Settings ▸ Workspace ▸ Email) and never anything else: mail never goes out through another account (rule 10).
 * It does not touch src/server/mailer.ts, whose `deliver()` it mirrors.
 */
import type postgres from "postgres";
import { open } from "./secret-box";
import { smtpTransport } from "./smtp-host";

export type MailConfig = { mode?: string; smtp?: { host?: string; port?: number; secure?: boolean; user?: string; pass?: string; fromName?: string; fromAddress?: string } };
export type OutMail = { to: string; subject: string; html: string; text: string; listUnsubscribe?: string };

/** SMTP with a host and a from address, or log mode. "off" and half-filled setups are not ready. */
export const mailReady = (c: MailConfig | null | undefined) => c?.mode === "log" || (c?.mode === "smtp" && Boolean(c.smtp?.host && c.smtp.fromAddress));

/** The organisation's mail setup, read with the caller's own sql client (the app's pool or the collab process's). */
export async function orgMailConfig(sql: postgres.Sql, workspaceId: string): Promise<MailConfig> {
  const [w] = await sql<{ email: MailConfig | null }[]>`select settings -> 'email' as email from workspaces where id = ${workspaceId}`;
  return w?.email ?? { mode: "off" };
}

/** A header value on one line: no line breaks, so a title can't add a header. */
const line = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);

/**
 * True only when the message was surely not accepted, so sending it again can't make a second copy: the server answered "try
 * later" (4xx) or refused the sign-in, or the failure happened before the message was handed over. A dropped or silent connection
 * in between (nodemailer's plain "Timeout", "Connection closed") is unknown, and unknown is never retried.
 */
export function safeToRetry(e: unknown): boolean {
  const x = (e ?? {}) as { responseCode?: number; code?: string; command?: string; message?: string };
  if (x.code === "EAUTH" || x.code === "EDNS") return true;
  if (x.responseCode) return x.responseCode < 500;
  if (/^(EHLO|HELO|STARTTLS|AUTH|MAIL FROM|RCPT TO)/.test(x.command ?? "")) return true;
  return /^(Connection timeout|Greeting never received)$|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/.test(x.message ?? "");
}

/** Sends (smtp) or only logs (log mode). Never throws: a failure comes back as status "failed" with the reason. */
export async function sendMail(cfg: MailConfig, m: OutMail): Promise<{ status: "sent" | "logged" | "failed"; error: string | null; retry?: boolean }> {
  const subject = line(m.subject);
  if (cfg.mode === "log") {
    console.info(`[pbs mail] log only: to=${m.to} subject=${JSON.stringify(subject)}`);
    return { status: "logged", error: null };
  }
  const s = cfg.smtp;
  if (cfg.mode !== "smtp" || !s?.host || !s.fromAddress) return { status: "failed", error: "Email isn't set up." };
  try {
    const t = await smtpTransport(s, s.user && s.pass ? open(s.pass) : "");
    await t.sendMail({ from: { name: line(s.fromName || "PBS"), address: s.fromAddress }, to: m.to, subject, text: m.text, html: m.html, headers: m.listUnsubscribe ? { "List-Unsubscribe": `<${line(m.listUnsubscribe)}>` } : undefined });
    return { status: "sent", error: null };
  } catch (e) {
    return { status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 500), retry: safeToRetry(e) };
  }
}

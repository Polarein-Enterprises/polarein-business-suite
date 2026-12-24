import "server-only";
/*
 * Email delivery, set up in Settings ▸ Workspace ▸ Email (src/components/settings/EmailSettings.tsx):
 * - off: PBS sends no email (the Send dialog offers "Open in my mail app" instead);
 * - smtp: through the workspace's SMTP server with nodemailer; the password is sealed with APP_SECRET;
 *   (sign-in links never use a workspace's server: signInMailConfig below);
 * - log: nothing leaves the server; each email is only written to the outbox (development).
 * Every email, whatever the mode, gets an outbox row (Settings ▸ Sent mail) with its status.
 */
import { and, asc, count, eq, gt, isNull, notInArray, or } from "drizzle-orm";
import { z } from "zod";
import { platformEmailConfig } from "@/lib/platform-mail";
import { db, schema } from "./db";
import { asSystem, withWorkspace } from "./db/tenant";
import { open } from "./secret-box";
import { safeToRetry } from "./mail-transport-shared";
import { smtpTransport } from "./smtp-host";

export const EMAIL_MODES = ["off", "smtp", "log"] as const;
export const emailConfigSchema = z.object({
  mode: z.enum(EMAIL_MODES),
  smtp: z
    .object({
      host: z.string().trim().max(253),
      port: z.number().int().min(1).max(65535),
      /** true: TLS from the start (port 465); false: STARTTLS when the server offers it (587, 25). */
      secure: z.boolean(),
      user: z.string().trim().max(254),
      /** Sealed with APP_SECRET (src/server/secret-box.ts); never sent to the browser. */
      pass: z.string().max(2000).optional(),
      fromName: z.string().trim().max(100),
      fromAddress: z.string().trim().max(254),
    })
    .optional(),
});
export type EmailConfig = z.infer<typeof emailConfigSchema>;

export async function emailConfig(workspaceId: string): Promise<EmailConfig> {
  const [ws] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  const r = emailConfigSchema.safeParse(ws?.settings?.email);
  return r.success ? r.data : { mode: "off" };
}

/**
 * Where sign-in links are sent from: the platform mailer (PBS_SMTP_*), else the mail setup of the oldest live organisation
 * on this server (the operator's own). Never any other organisation: its admin could point SMTP at their own server and
 * read someone else's link. A failure doesn't fall through to another one.
 */
export async function signInMailConfig(): Promise<EmailConfig> {
  const platform = platformEmailConfig();
  if (platform) return platform;
  const [oldest] = await asSystem(() => db.select({ id: schema.workspaces.id }).from(schema.workspaces).where(isNull(schema.workspaces.deletedAt)).orderBy(asc(schema.workspaces.createdAt), asc(schema.workspaces.id)).limit(1));
  return oldest ? withWorkspace(oldest.id, () => emailConfig(oldest.id)) : { mode: "off" };
}

/** Whether PBS can send email at all right now. */
export const emailReady = (c: EmailConfig) => c.mode === "log" || (c.mode === "smtp" && Boolean(c.smtp?.host && c.smtp.fromAddress));

/** Emails this person sent in the last hour (every status counts, so failures can't be retried without limit). Invitations have their own limit. */
export async function sentLastHour(senderId: string) {
  const o = schema.outbox;
  const [r] = await db.select({ n: count() }).from(o).where(and(eq(o.senderId, senderId), gt(o.createdAt, new Date(Date.now() - 3600_000)), or(isNull(o.itemRef), notInArray(o.itemRef, ["invitation", "invitation-retry"]))));
  return r?.n ?? 0;
}

export type Mail = { to: string; subject: string; html: string; text: string; attachments?: { filename: string; content: string | Buffer; contentType: string; /** Shown inside the mail, as cid:<this>. */ cid?: string }[] };
/** `redact`: a secret in the mail (a sign-in link) that the outbox row stores as "[redacted]". */
export type MailMeta = { workspaceId: string; senderId: string; replyTo?: { name: string; address: string }; pageId?: string | null; itemRef: string; redact?: string };

/** Sends (or logs) each email and records it in the outbox. Never throws for a failed recipient: see `status`. `own`: sends from the person's own mailbox instead of the workspace's setup. */
export async function deliver(cfg: EmailConfig, mails: Mail[], meta: MailMeta, own?: (m: Mail) => Promise<void>) {
  if (!mails.length) return [];
  let send: ((m: Mail) => Promise<void>) | null = own ?? null;
  if (own) cfg = { mode: "smtp" };
  else if (cfg.mode === "smtp" && cfg.smtp) {
    const s = cfg.smtp;
    // Built once, at the first send, so a refused or unresolvable host is recorded per mail like any other failure.
    let transport: ReturnType<typeof smtpTransport> | null = null;
    send = async (m) => {
      transport ??= smtpTransport(s, s.user && s.pass ? open(s.pass) : "");
      await (await transport).sendMail({ from: { name: s.fromName || "PBS", address: s.fromAddress }, to: m.to, replyTo: meta.replyTo, subject: m.subject, text: m.text, html: m.html, attachments: m.attachments });
    };
  }
  const out: { to: string; status: "sent" | "logged" | "failed"; error: string | null; retry?: boolean }[] = [];
  for (const m of mails) {
    let status: "sent" | "logged" | "failed" = "logged";
    let error: string | null = null;
    let retry = false;
    if (cfg.mode === "log") console.info(`[pbs mail] log only: to=${m.to} subject=${JSON.stringify(m.subject)}`);
    else if (!send) [status, error] = ["failed", "Email isn't set up."];
    else
      try {
        await send(m);
        status = "sent";
      } catch (e) {
        [status, error] = ["failed", (e instanceof Error ? e.message : String(e)).slice(0, 500)];
        retry = safeToRetry(e);
      }
    const keep = (t: string) => (meta.redact ? t.replaceAll(meta.redact, "[redacted]") : t);
    await db.insert(schema.outbox).values({ workspaceId: meta.workspaceId, senderId: meta.senderId, to: m.to, subject: m.subject, html: keep(m.html), text: keep(m.text), status, error, pageId: meta.pageId ?? null, itemRef: meta.itemRef, sentAt: status === "failed" ? null : new Date() });
    out.push({ to: m.to, status, error, ...(retry ? { retry } : {}) });
  }
  return out;
}

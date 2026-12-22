/*
 * The platform mailer: the operator's own SMTP account, set in the server's environment (PBS_SMTP_*). Sign-in links
 * go only through it (or, when it isn't set, through the oldest organisation on the server: src/server/mailer.ts
 * signInMailConfig), never through an SMTP server a workspace admin typed in, so no organisation can read another
 * person's sign-in link. No "server-only" import: the node:tests load it.
 */
import { seal } from "../server/secret-box";
import { asOperator } from "../server/smtp-host";
import type { EmailConfig } from "../server/mailer";

/** The env-configured mailer, or null when PBS_SMTP_HOST or PBS_SMTP_FROM is missing or the port is invalid. */
export function platformEmailConfig(env: Record<string, string | undefined> = process.env): EmailConfig | null {
  const host = env.PBS_SMTP_HOST?.trim();
  const from = env.PBS_SMTP_FROM?.trim();
  if (!host || !from) return null;
  const port = env.PBS_SMTP_PORT?.trim() ? Number(env.PBS_SMTP_PORT) : 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const secure = env.PBS_SMTP_SECURE ? ["1", "true"].includes(env.PBS_SMTP_SECURE.trim().toLowerCase()) : port === 465;
  // The mailer opens a sealed password, so the env value is sealed in memory (APP_SECRET) rather than adding a second code path.
  const pass = env.PBS_SMTP_PASSWORD ? seal(env.PBS_SMTP_PASSWORD, env.APP_SECRET ?? "") : undefined;
  // Marked as the operator's own, which may be on a private network (src/server/smtp-host.ts).
  return { mode: "smtp", smtp: asOperator({ host, port, secure, user: env.PBS_SMTP_USER?.trim() ?? "", pass, fromName: "PBS", fromAddress: from }) };
}

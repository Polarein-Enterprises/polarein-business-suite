/*
 * Where a workspace's own SMTP server may be: a public host name or address on a mail port. Stops "Settings ▸ Email" from
 * being used to make the server connect to its own network (the database, cloud metadata, other containers). Checked when
 * saved and again at every connect: the name is resolved, every address must be public, and the socket goes to the checked
 * address while TLS still verifies the name. All three senders (mailer, collab alerts, reminders) use smtpTransport.
 * The operator's own mailer (PBS_SMTP_*) is exempt. No "server-only": the collab process loads it.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress } from "../lib/ssrf";

export const SMTP_PORTS = [25, 465, 587, 2525];
const PRIVATE = "That address is on a private network. Use your mail provider's public server name.";
const PUBLIC_NAME = "Enter your mail provider's public server name, e.g. smtp.example.com.";

/** Replaceable in tests: DNS, and hosts a test is allowed to reach on this machine. */
export const smtpNet = {
  lookup: (host: string): Promise<{ address: string; family: number }[]> => lookup(host, { all: true }),
  allow: (_host: string): boolean => false,
};

/** A symbol, so no stored or imported settings can carry it. */
const OPERATOR = Symbol.for("pbs.smtp.operator");
export const asOperator = <T extends object>(smtp: T): T => Object.assign(smtp, { [OPERATOR]: true });

const clean = (host: string) => host.trim().toLowerCase().replace(/\.$/, "");

/** Why this SMTP host and port are refused on sight, or null. */
export function smtpTargetError(host: string, port: number): string | null {
  const h = clean(host);
  if (!SMTP_PORTS.includes(port)) return `Use a mail port: ${SMTP_PORTS.join(", ")}.`;
  if (isIP(h)) return isPrivateAddress(h) ? PRIVATE : null;
  if (!h.includes(".") || h === "localhost" || /\.(localhost|local|internal|lan|home|corp|docker)$/.test(h)) return PUBLIC_NAME;
  // "127.1", "0x7f.1" and the like are addresses in disguise: no real name ends in a number.
  if (/(^|\.)(\d+|0x[0-9a-f]*)$/.test(h)) return PUBLIC_NAME;
  return null;
}

/** At save: the same, plus a name that already resolves to a private address. A name that doesn't resolve yet is checked at connect. */
export async function smtpSaveError(host: string, port: number): Promise<string | null> {
  const refused = smtpTargetError(host, port);
  if (refused || isIP(clean(host))) return refused;
  const found = await smtpNet.lookup(clean(host)).catch(() => []);
  return found.some((a) => isPrivateAddress(a.address)) ? PRIVATE : null;
}

/** Where to connect for this setup: a checked address, and the name TLS must verify. Throws for a refused host. */
export async function smtpEndpoint(s: { host?: string; port?: number }): Promise<{ host: string; tls?: { servername: string } }> {
  const host = clean(s.host ?? "");
  if ((s as Record<symbol, unknown>)[OPERATOR] || smtpNet.allow(host)) return { host: s.host ?? "" };
  const refused = smtpTargetError(host, s.port ?? 587);
  if (refused) throw new Error(refused);
  if (isIP(host)) return { host };
  const found = await smtpNet.lookup(host);
  if (!found.length || found.some((a) => isPrivateAddress(a.address))) throw new Error(PRIVATE);
  return { host: (found.find((a) => a.family === 4) ?? found[0]).address, tls: { servername: host } };
}

/** The one nodemailer transport for a workspace's (or the operator's) SMTP setup. `password` is already opened. */
export async function smtpTransport(s: { host?: string; port?: number; secure?: boolean; user?: string }, password: string) {
  const at = await smtpEndpoint(s);
  const nodemailer = await import("nodemailer");
  return nodemailer.createTransport({
    ...at,
    port: s.port,
    secure: s.secure,
    requireTLS: !s.secure && s.port !== 25,
    auth: s.user ? { user: s.user, pass: password } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

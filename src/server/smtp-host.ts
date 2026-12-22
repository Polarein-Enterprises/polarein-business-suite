/*
 * Where a workspace's own SMTP server may be: a public host name or address on a mail port. Stops "Settings ▸ Email" from
 * being used to make the server connect to its own network (the database, cloud metadata, other containers).
 * ponytail: checks the name as typed; a public name that resolves to a private address is not caught here.
 */
import { isIP } from "node:net";
import { isPrivateAddress } from "@/lib/ssrf";

export const SMTP_PORTS = [25, 465, 587, 2525];

/** Why this SMTP host and port are refused, or null. */
export function smtpTargetError(host: string, port: number): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!SMTP_PORTS.includes(port)) return `Use a mail port: ${SMTP_PORTS.join(", ")}.`;
  if (isIP(h)) return isPrivateAddress(h) ? "That address is on a private network. Use your mail provider's public server name." : null;
  if (!h.includes(".") || h === "localhost" || /\.(localhost|local|internal|lan|home|corp|docker)$/.test(h)) return "Enter your mail provider's public server name, e.g. smtp.example.com.";
  return null;
}

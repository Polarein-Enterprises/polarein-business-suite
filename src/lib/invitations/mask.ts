/* 7.8 GP-6: what the public landing page may show of the invited address: "p***@polarein.in". Pure. */
import { isInviteEmail } from "../org-invite";

/** First letter only, always three stars (so the length does not leak); nothing for a one-letter name. */
export function maskEmail(email: string): string {
  if (typeof email !== "string" || !isInviteEmail(email)) return "***";
  const at = email.lastIndexOf("@");
  return `${at > 1 ? email[0] : ""}***${email.slice(at)}`;
}

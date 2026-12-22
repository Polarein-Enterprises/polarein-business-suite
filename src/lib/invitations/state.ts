/* 7.8 GP-6/GP-7: the one place that decides how an invitation changes. Pure. */
export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";
export type InvitationAction = "accept" | "revoke" | "expire" | "resend" | "edit";

export type InvitationClock = { status: InvitationStatus; expiresAt: Date };

/** A pending row past its expiry counts as expired before the nightly job has run. An unreadable date is past. */
export const effectiveStatus = (inv: InvitationClock, now: Date): InvitationStatus =>
  inv.status === "pending" && !(inv.expiresAt.getTime() > now.getTime()) ? "expired" : inv.status;

/**
 * The status the row gets, or null when the action is not allowed. Accepted and revoked are final ("Invite
 * again" makes a new row); only Resend brings an expired one back to pending. "expire" is the nightly job's.
 */
export function nextStatus(inv: InvitationClock, action: InvitationAction, now: Date): InvitationStatus | null {
  const is = effectiveStatus(inv, now);
  switch (action) {
    case "accept":
      return is === "pending" ? "accepted" : null;
    case "revoke":
      return is === "pending" ? "revoked" : null;
    case "edit":
      return is === "pending" ? "pending" : null;
    case "expire":
      return inv.status === "pending" && is === "expired" ? "expired" : null;
    case "resend":
      return is === "pending" || is === "expired" ? "pending" : null;
    default:
      return null;
  }
}

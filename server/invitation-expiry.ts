/*
 * 7.8 GP-7: expires unused invitations. Hourly, so "nightly" survives restarts; sign-in checks the date itself
 * (acceptInvitations), so nothing depends on this having run. Started from server/collab.ts (needs a collab restart).
 */
import { expireInvitations } from "../src/server/general/invitations";

export function startInvitationExpiry(every = 3_600_000) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    expireInvitations()
      .catch((e) => console.error("[invitation-expiry]", (e as Error).message))
      .finally(() => void (busy = false));
  };
  tick();
  return setInterval(tick, every).unref();
}

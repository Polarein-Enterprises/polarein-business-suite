/* A per-person sliding-window limit for the actions that call out (Claude, calendar providers, mail, invites). */
const hits = new Map<string, number[]>();

/** True when `key` already made `max` calls in the last `windowMs`; otherwise records this call. */
// ponytail: in-memory, per process (resets on restart, not shared between instances); move to rate-limit.ts's table when PBS runs more than one Node process.
export function limited(key: string, max: number, windowMs = 60_000, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.delete(hits.keys().next().value!);
  return false;
}

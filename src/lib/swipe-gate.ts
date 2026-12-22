/*
 * One trackpad swipe moves the calendar one range (7.4). Pure, so it can be tested without a browser.
 *
 * After a swipe, the trackpad keeps sending decaying "inertia" wheel events for up to a second or two. Those must not move the
 * calendar again, so the gate locks. It used to unlock only after 180 ms with no wheel event at all; a second swipe started while
 * the first one's inertia was still running never left that gap, so it was swallowed until the cursor moved (which took long
 * enough for the gap). Now a new swipe is also recognised from the deltas themselves: inertia only ever falls, so a clear rise
 * after it has fallen, or a change of direction, is a new swipe.
 */
export type SwipeGate = { feed(dx: number, now: number): number; reset(): void };

const TRIGGER = 60; // px of sideways travel that moves one range
const SETTLE_MS = 200; // ignore rises this soon after a move: the finger that caused it is still moving
const QUIET_MS = 180; // no wheel event for this long: the gesture and its inertia have ended

/** Feed each sideways wheel delta; returns +1 or -1 when the calendar should move, else 0. */
export function swipeGate(): SwipeGate {
  let sum = 0;
  let locked = false;
  let lockedAt = 0;
  let dir = 0;
  let low = Infinity; // smallest delta seen since the lock
  let lastAt = -Infinity;
  const reset = () => ((sum = 0), (locked = false), (low = Infinity));
  return {
    reset,
    feed(dx, now) {
      if (now - lastAt > QUIET_MS) reset();
      lastAt = now;
      const a = Math.abs(dx);
      if (locked) {
        const settled = now - lockedAt >= SETTLE_MS;
        const flipped = Math.sign(dx) !== 0 && Math.sign(dx) !== dir;
        const rose = a > low * 2 + 4;
        low = Math.min(low, a);
        if (!settled || (!flipped && !rose)) return 0;
        reset(); // a new swipe has begun
      }
      sum += dx;
      if (Math.abs(sum) <= TRIGGER) return 0;
      dir = Math.sign(sum);
      locked = true;
      lockedAt = now;
      low = Infinity;
      sum = 0;
      return dir;
    },
  };
}

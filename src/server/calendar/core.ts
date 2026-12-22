/*
 * 7.4 Calendar: shared gate for every calendar server function. Guests (clients) have no Calendar at all (build plan D8,
 * decision 18 for My day), so every entry point calls requireCalendarUser first.
 */
import { MeetingError, type User } from "../meetings/core";

export const CALENDAR_FORBIDDEN = "Calendar isn't available to guests.";

/** Returns the person, or throws FORBIDDEN for a guest. Reuses the meetings error type so action wrappers map it the same way. */
export function requireCalendarUser<U extends Pick<User, "role">>(user: U): U {
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", CALENDAR_FORBIDDEN);
  return user;
}

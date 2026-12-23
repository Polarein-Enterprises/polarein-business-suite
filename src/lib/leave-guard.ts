/*
 * A screen with unsaved changes registers how to ask before it is left. Links are caught by the screen itself; code that
 * navigates on its own (the command palette, shortcuts) calls mayLeave() first.
 */
let guard: (() => boolean) | null = null;

/** Returns the way to take it away again. */
export function setLeaveGuard(ask: () => boolean) {
  guard = ask;
  return () => {
    if (guard === ask) guard = null;
  };
}

export const mayLeave = () => !guard || guard();

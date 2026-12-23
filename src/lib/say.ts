/* A short line at the bottom of the screen, for actions whose own menu closes on select. CommandPalette (always mounted) shows it. */
export const SAY_EVENT = "pbs:say";
export type Said = { text: string; undo?: () => void };
export const say = (text: string, undo?: () => void) => void window.dispatchEvent(new CustomEvent<Said>(SAY_EVENT, { detail: { text, undo } }));

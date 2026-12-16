/** Join class names, skipping falsy values. No merging: later classes do not override earlier ones by magic. */
/** Dropdown trigger with a trailing chevron: 8 px from the label, 16 px in from the right edge. Pair with a 16 px chevron icon. */
export const chevTrigger = "gap-2! pr-4!";

export function cx(...parts: Array<string | false | null | undefined | 0>): string {
  return parts.filter(Boolean).join(" ");
}

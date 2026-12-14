/*
 * 7.2 board view (workspace-plan 3A): what dragging a card from one group to another writes to the group property.
 * Pure, so the rule is tested on its own (board.test.ts). Group keys are applyView's (src/lib/views/apply.ts).
 */
import type { Prop } from "@/lib/props/types";
import { EMPTY } from "./apply";

type P = Pick<Prop, "type" | "options"> & { config?: Prop["config"] };

/** Property types a board can group by and write back to when a card moves. */
export const BOARD_TYPES: Prop["type"][] = ["status", "select", "multi_select", "person", "checkbox"];
export const boardGroupable = (p: Pick<Prop, "type">) => BOARD_TYPES.includes(p.type);

/**
 * The new cell value when a card moves from group `from` to group `to`, or null when the move can't be written
 * (same group, a type that isn't writable such as a date bucket or formula, or a group for a deleted option).
 * Multi-value types (multi-select, person) swap `from` for `to` and keep the rest, as Notion does.
 */
export function boardMove(p: P, current: unknown, from: string, to: string): { value: unknown } | null {
  if (from === to || !boardGroupable(p)) return null;
  if (p.type === "checkbox") return to === "true" || to === "false" ? { value: to === "true" } : null;
  if (to !== EMPTY && (p.type === "select" || p.type === "status" || p.type === "multi_select") && !p.options.some((o) => o.id === to)) return null;
  if (p.type === "select" || p.type === "status") return { value: to === EMPTY ? null : to };
  const list = Array.isArray(current) ? current.filter((x): x is string => typeof x === "string") : [];
  if (to === EMPTY) return { value: null };
  if (p.type === "person" && p.config?.person?.limit === 1) return { value: [to] };
  const next = [...list.filter((x) => x !== from && x !== to), to];
  return { value: next };
}

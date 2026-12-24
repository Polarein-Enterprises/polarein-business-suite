/* Every formula function: the base table (functions.ts) plus the maths and page functions (math.ts). */
import { BASE_FUNCS, type Fn } from "./functions";
import { buildMath, buildPage } from "./math";

export const FUNCS: Record<string, Fn> = { ...BASE_FUNCS, ...buildMath(), ...buildPage() };

const LOWER = new Map([...Object.keys(FUNCS), "let", "lets", "prop"].map((n) => [n.toLowerCase(), n]));
/** A function name as the table spells it: names work in any case (SUM, Sum, sum). Unknown names come back as typed. */
export const canon = (name: string): string => (LOWER.get(name) === name ? name : (LOWER.get(name.toLowerCase()) ?? name));

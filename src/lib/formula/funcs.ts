/* Every formula function: the base table (functions.ts) plus the maths and page functions (math.ts). */
import { BASE_FUNCS, type Fn } from "./functions";
import { buildMath, buildPage } from "./math";

export const FUNCS: Record<string, Fn> = { ...BASE_FUNCS, ...buildMath(), ...buildPage() };

import "server-only";
import type { ReckonReport, SheetInput } from "../contract";

/** Reckon's calculation. Its model files (about 1 MB) stay on the server: only ./server may import them. */
export type ReckonEngine = { buildReport(input: SheetInput): ReckonReport | Promise<ReckonReport> };

/** Reckon's exported folder isn't in PBS yet (README.md, "Putting Reckon in"). null: the module is off. */
export const reckonEngine: ReckonEngine | null = null;

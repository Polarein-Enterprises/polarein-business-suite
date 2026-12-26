import type { ReckonReport, SheetColumn } from "./contract";

/** What the server says about one block. hidden: a guest, or the module is off: nothing is shown at all. */
export type ReckonAnswer = { state: "ready"; title: string; columns: SheetColumn[]; report: ReckonReport } | { state: "hidden" | "unavailable" | "too_big" };

import type { ComponentType } from "react";
import type { MappingOverrides, Recognition, ReckonReport, SheetColumn } from "../contract";

/** Reckon's own React parts: plain React, coloured by the --reckon-* variables in ../reckon.css. */
export type ReckonParts = {
  ReckonReport: ComponentType<{ report: ReckonReport; onOpenRow?: (rowId: string) => void; onCorrect?: () => void }>;
  ReckonBadge: ComponentType<{ onClick?: () => void }>;
  ReckonColumns: ComponentType<{ recognition: Recognition; columns: SheetColumn[]; /** What is stored now, so quick corrections in a row build on each other. */ overrides?: MappingOverrides; /** Gets all corrections, not only the changed one. */ onChange: (overrides: MappingOverrides) => void }>;
};

/** null until Reckon's exported folder is in (README.md): then the "/" item, the block and the badge show nothing. */
export const reckonParts: ReckonParts | null = null;

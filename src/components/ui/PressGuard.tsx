"use client";

import { useEffect } from "react";
import { installPressGuard } from "@/lib/press-guard";

/** Mounted once, in the root layout (src/lib/press-guard.ts). */
export function PressGuard() {
  useEffect(() => installPressGuard(), []);
  return null;
}

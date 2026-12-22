"use client";

import { useRef, type ReactNode } from "react";
import { cx } from "./cx";

/** Shows `skeleton` while `loading`, then the children, faded in over 160 ms (no fade if it never loaded). */
export function SkeletonHandoff({ loading, skeleton, className, children }: { loading: boolean; skeleton: ReactNode; className?: string; children: ReactNode }) {
  const wasLoading = useRef(loading);
  if (loading) wasLoading.current = true;
  if (loading) return <>{skeleton}</>;
  return <div className={cx(wasLoading.current && "pbs-skel-handoff", className)}>{children}</div>;
}

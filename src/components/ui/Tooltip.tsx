"use client";

import { Tooltip as RT } from "radix-ui";
import type { ReactNode } from "react";
import { Kbd } from "./Kbd";
import { cx } from "./cx";

export interface TooltipProps {
  /** What the control does, in a few words. */
  content: ReactNode;
  /** Keyboard shortcut shown at the end, e.g. "C" or "⌘K". */
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  children: ReactNode;
  /** Delay in ms before showing; Radix default is too slow for a dense UI. */
  delay?: number;
  /** Controlled, for a trigger that also opens it on tap. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

/** Wrap the app (or a page) once; Tooltip also works without it. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RT.Provider delayDuration={350} skipDelayDuration={200}>
      {children}
    </RT.Provider>
  );
}

export function Tooltip({ content, shortcut, side = "top", align = "center", children, delay, open, onOpenChange, className }: TooltipProps) {
  return (
    <RT.Provider delayDuration={delay ?? 350} skipDelayDuration={200}>
      <RT.Root open={open} onOpenChange={onOpenChange}>
        <RT.Trigger asChild>{children}</RT.Trigger>
        <RT.Portal>
          <RT.Content
            side={side}
            align={align}
            sideOffset={6}
            collisionPadding={8}
            className={cx("pbs-tooltip pop-in z-50 flex max-w-72 items-center gap-2 rounded-sm bg-tooltip px-2 py-1 text-xs font-medium text-tooltip-ink shadow-md", className)}
          >
            <span>{content}</span>
            {shortcut ? <Kbd tone="inverse">{shortcut}</Kbd> : null}
          </RT.Content>
        </RT.Portal>
      </RT.Root>
    </RT.Provider>
  );
}

/** A disabled control with why it's off. Disabled buttons take no pointer events, so the tooltip sits on a focusable wrapper. */
export function DisabledReason({ reason, children }: { reason: string; children: ReactNode }) {
  return (
    <Tooltip content={reason}>
      <span tabIndex={0} aria-label={reason} className="inline-flex cursor-not-allowed rounded-sm">
        {children}
      </span>
    </Tooltip>
  );
}

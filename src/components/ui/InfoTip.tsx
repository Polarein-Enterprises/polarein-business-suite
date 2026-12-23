"use client";

import { useState } from "react";
import { IconInfo } from "./icons";
import { Tooltip } from "./Tooltip";

/** A small (i) whose tooltip carries the detail a label would otherwise spell out. */
export function InfoTip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip content={text} open={open} onOpenChange={setOpen} className="pbs-tip-tap">
      {/* A finger can't hover: a tap opens it too, and Radix must not close it for the same tap. (44 px to hit: globals.css.) */}
      <button
        type="button"
        aria-label={text}
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
        className="inline-flex size-5 items-center justify-center rounded-full text-ink-3 hover:text-ink"
      >
        <IconInfo size={14} />
      </button>
    </Tooltip>
  );
}

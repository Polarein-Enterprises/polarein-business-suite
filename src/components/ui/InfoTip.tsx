"use client";

import { IconInfo } from "./icons";
import { Tooltip } from "./Tooltip";

/** A small (i) whose tooltip carries the detail a label would otherwise spell out. */
export function InfoTip({ text }: { text: string }) {
  return (
    <Tooltip content={text}>
      <button type="button" aria-label={text} className="inline-flex size-5 items-center justify-center rounded-full text-ink-3 hover:text-ink">
        <IconInfo size={14} />
      </button>
    </Tooltip>
  );
}

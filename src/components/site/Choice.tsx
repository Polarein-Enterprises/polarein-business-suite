"use client";
/* One choice out of a few; the marker slides from one to the next. */
import { motion } from "motion/react";
import { useId } from "react";

export function Choice({ label, items, value, onPick }: { label: string; items: string[]; value: number; onPick: (n: number) => void }) {
  const id = useId();
  return (
    <div className="mk-choice" role="group" aria-label={label}>
      {items.map((text, n) => (
        <button key={text} type="button" aria-pressed={value === n} onClick={() => onPick(n)}>
          {value === n ? <motion.i layoutId={id} transition={{ type: "spring", stiffness: 420, damping: 36 }} /> : null}
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
}

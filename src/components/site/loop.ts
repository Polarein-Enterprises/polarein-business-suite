"use client";
/* What keeps the page moving: a frame loop and a step counter. Both rest while their part is off the screen or motion is paused. */
import { useInView } from "motion/react";
import { useEffect, useRef, useState, type RefObject } from "react";

/** Calls draw(seconds since the last frame) on every frame while `ref` is on the screen. */
export function useLoop(ref: RefObject<HTMLElement | null>, live: boolean, draw: (dt: number) => void) {
  const seen = useInView(ref, { amount: 0.2 });
  const latest = useRef(draw);
  useEffect(() => { latest.current = draw; });
  useEffect(() => {
    if (!live || !seen) return;
    let last = performance.now(), id = requestAnimationFrame(function frame(now) {
      latest.current(Math.min(0.1, Math.max(0, now - last) / 1000));
      last = now;
      id = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(id);
  }, [live, seen]);
}

/** Counts 0 to count - 1 and round again, one step every `ms`. */
export function useCycle(ref: RefObject<HTMLElement | null>, count: number, ms: number, live: boolean) {
  const seen = useInView(ref, { amount: 0.4 });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!live || !seen) return;
    const id = setInterval(() => setN((v) => (v + 1) % count), ms);
    return () => clearInterval(id);
  }, [count, ms, live, seen]);
  return n;
}

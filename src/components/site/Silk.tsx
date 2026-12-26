"use client";
/* The moving light of the first screen, for a section of its own. */
import { useEffect, useRef } from "react";
import { startField, type Palette } from "./field";
import { useLoop } from "./loop";

export function Silk({ palette, live }: { palette: Palette; live: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), field = useRef<ReturnType<typeof startField>>(null), time = useRef(40);
  const draw = (dt: number) => { time.current += dt; field.current?.draw(palette, palette, 0, { x: 0, y: 0 }, time.current, 1); };
  useEffect(() => {
    field.current = startField(canvas.current!);
    const fit = new ResizeObserver(() => { field.current?.resize(); field.current?.draw(palette, palette, 0, { x: 0, y: 0 }, time.current, 1); });
    fit.observe(canvas.current!);
    return () => fit.disconnect();
  }, [palette]);
  useLoop(canvas, live, draw);
  return <canvas ref={canvas} className="mk-field" aria-hidden />;
}

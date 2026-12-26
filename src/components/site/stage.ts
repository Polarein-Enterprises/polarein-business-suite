/* Where the pinned part of the marketing page is. Pure, so a test can run it. */
export type Stop = { from: number; to: number };

/** The scenes of the story, in window heights scrolled since it began. A scene holds from `from` to `to`; between two of them one turns into the next. */
export const STOPS: Stop[] = [
  { from: 0, to: 0.1 }, // the promise, with the parts of the day around it
  { from: 1.0, to: 1.4 }, // one window
  { from: 1.95, to: 2.85 }, // talk
  { from: 3.25, to: 4.15 }, // notes
  { from: 4.55, to: 5.45 }, // table
  { from: 5.95, to: 6.9 }, // client
];
export const LENGTH = STOPS[STOPS.length - 1].to + 1; // the last window height scrolls the stage away

/** The scene at `y` with a fraction: 2.5 is halfway between the talk and the notes. */
export function stageAt(y: number, stops = STOPS): number {
  for (let n = 0; n < stops.length; n++) {
    if (y <= stops[n].to) {
      if (n === 0 || y >= stops[n].from) return n;
      const last = stops[n - 1].to;
      return n - 1 + (y - last) / (stops[n].from - last);
    }
  }
  return stops.length - 1;
}

/** Past the first part of a scene: time for the pointer to press the button that leads to the next one. */
export const isLate = (y: number, stops = STOPS) => stops.some((s) => y > s.from + (s.to - s.from) * 0.4 && y <= s.to);

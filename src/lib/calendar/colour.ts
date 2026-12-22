/* 7.4: a Google calendar's hex colour as the nearest of the ten tag colours the grid draws with (src/lib/props/registry.ts). */
import type { OptionColor } from "../props/types";

/** Hue bands in degrees, [from, to) on the colour wheel; a colour with little saturation is gray. */
const BANDS: [OptionColor, number][] = [["orange", 40], ["amber", 62], ["olive", 85], ["green", 165], ["teal", 190], ["blue", 258], ["purple", 308], ["pink", 345]];

export function nearestTagColour(hex: string | null | undefined): OptionColor {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? "").trim());
  if (!m) return "blue";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.12 || max < 0.15) return "gray";
  const h = ((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
  if (h < 15 || h >= 345) return "red";
  return BANDS.find(([, to]) => h < to)![0];
}

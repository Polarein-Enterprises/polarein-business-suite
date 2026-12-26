"use client";
/*
 * Performance: a landscape of columns (six places, July to December) that turns, breathes and rebuilds itself for orders,
 * workload and deadlines. The big figure is the sum of what is drawn. Plain canvas, no library.
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Choice } from "./Choice";
import { useCycle, useLoop } from "./loop";

const N = 12, M = 6;
const PLACES = ["p1", "p2", "p3", "p4", "p5", "p6"] as const, MONTHS = ["m1", "m2", "m3", "m4", "m5", "m6"] as const;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }), whole = new Intl.NumberFormat("en-IN");

// Example figures, 0 to 1 for each half month (i) and place (j); `top` is what a full column stands for.
const SETS = [
  { top: 180_000, round: 500, high: (i: number, j: number) => clamp(0.18 + (i / 11) * 0.55 + 0.24 * Math.sin(i * 0.9 + j * 1.9), 0.06) },
  { top: 48, round: 1, high: (i: number, j: number) => clamp(0.14 + 0.86 * Math.exp(-((i - 5.5 - 3.4 * Math.sin(j * 1.25)) ** 2) / 7), 0.06) },
  { top: 14, round: 1, high: (i: number, j: number) => clamp((((i * 7 + j * 13) % 11) / 10) ** 1.7, 0.07) },
];
const value = (set: number, i: number, j: number) => Math.round((SETS[set].high(i, j) * SETS[set].top) / SETS[set].round) * SETS[set].round;
const cells = Array.from({ length: N * M }, (_, n) => [n % N, Math.floor(n / N)] as const);
const SUMS = SETS.map((_, s) => cells.reduce((sum, [i, j]) => sum + value(s, i, j), 0));
const PEAKS = SETS.map((_, s) => cells.reduce((a, b) => (value(s, ...b) > value(s, ...a) ? b : a)));
const show = (set: number, v: number) => (set === 0 ? inr : whole).format(v);

const mix = (a: number[], b: number[], k: number) => `rgb(${a.map((v, n) => Math.round(v + (b[n] - v) * k)).join(" ")})`;
const COLD = [[222, 230, 255], [190, 204, 252], [168, 184, 243]], WARM = [[98, 142, 255], [34, 78, 232], [18, 46, 160]], MARK = [[255, 201, 168], [255, 138, 84], [222, 98, 48]], PAPER = [244, 246, 251];

export function Columns({ still, live }: { still: boolean; live: boolean }) {
  const t = useTranslations("site.see");
  const root = useRef<HTMLElement>(null), canvas = useRef<HTMLCanvasElement>(null), figure = useRef<HTMLElement>(null), tag = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const turn = useCycle(root, SETS.length, 4200, live && !still && picked === null), set = picked ?? turn;
  const sim = useRef({ t: 0, since: still ? 9 : 0, from: cells.map(() => 0), sum: 0, was: 0, set: 0, mark: cells.map(() => 0), x: -1, y: -1 });

  const draw = (dt: number) => {
    const s = sim.current, c = canvas.current!, W = c.clientWidth, H = c.clientHeight, dpr = Math.min(1.5, devicePixelRatio || 1);
    if (!W) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    s.t += dt;
    // A wave runs across the field and takes every column from where it stands to its new height.
    const reach = (i: number, j: number) => { const k = clamp((s.since - (i + j) * 0.05) / 0.9); return 1 - (1 - k) ** 4 * Math.cos(k * 5); };
    if (s.set !== set) { cells.forEach(([i, j], n) => { s.from[n] += (SETS[s.set].high(i, j) - s.from[n]) * reach(i, j); }); s.was = s.sum; s.set = set; s.since = still ? 9 : 0; }
    s.since += dt;
    const wide = W > 900, S = wide ? Math.min(W * 0.04, H * 0.078) : Math.min(W / 15.5, H * 0.1), cx = W * (wide ? 0.65 : 0.53), cy = H * (wide ? 0.6 : 0.64), tall = S * 4.2;
    const yaw = 0.64 + (still ? 0 : Math.sin(s.t * 0.4) * 0.17), ca = Math.cos(yaw), sa = Math.sin(yaw), pitch = 0.52;
    const at = (x: number, y: number, z: number) => { const a = x - N / 2, b = y - M / 2; return [cx + (a * ca - b * sa) * S, cy + (a * sa + b * ca) * S * pitch - z * tall] as const; };
    const area = (points: (readonly [number, number])[], colour: string | CanvasGradient) => { g.beginPath(); points.forEach(([x, y], n) => (n ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fillStyle = colour; g.fill(); };
    area([at(-0.5, -0.5, 0), at(N + 0.5, -0.5, 0), at(N + 0.5, M + 0.5, 0), at(-0.5, M + 0.5, 0)], "rgb(34 60 150 / .055)");

    const order = cells.map(([i, j], n) => ({ i, j, n, z: s.from[n] + (SETS[set].high(i, j) - s.from[n]) * reach(i, j) + (still ? 0 : Math.sin(s.t * 1.7 + i * 0.55 + j * 0.8) * 0.018), deep: (i + 0.5) * sa + (j + 0.5) * ca })).sort((a, b) => a.deep - b.deep);
    // The column under the pointer is marked, else the highest one.
    let on = PEAKS[set][1] * N + PEAKS[set][0];
    if (s.x >= 0) for (const o of order) { const [x, y] = at(o.i + 0.5, o.j + 0.5, o.z), foot = at(o.i + 0.5, o.j + 0.5, 0)[1]; if (Math.abs(s.x - x) < S * 0.55 && s.y > y - S * 0.35 && s.y < foot + S * 0.35) on = o.n; }
    for (const { i, j, n, z: high } of order) {
      s.mark[n] += ((n === on ? 1 : 0) - s.mark[n]) * (still ? 1 : 1 - Math.exp(-dt * 9));
      const z = Math.max(0.01, high) + s.mark[n] * (s.x >= 0 ? 0.06 : 0), w = 0.12, a = i + w, b = i + 1 - w, e = j + w, f = j + 1 - w, k = clamp(high) ** 1.2;
      const tint = (face: number) => COLD[face].map((v, m) => { const c = v + (WARM[face][m] - v) * k; return c + (MARK[face][m] - c) * s.mark[n]; });
      // The sides lose their colour towards the floor, like glass.
      const side = (face: number) => { const high = at(b, f, z)[1], g2 = g.createLinearGradient(0, high, 0, Math.max(high + 1, at(b, f, 0)[1])), c = tint(face); g2.addColorStop(0, mix(c, c, 0)); g2.addColorStop(1, mix(c, PAPER, 0.62)); return g2; };
      area([at(b, e, 0), at(b, f, 0), at(b, f, z), at(b, e, z)], side(2));
      area([at(a, f, 0), at(b, f, 0), at(b, f, z), at(a, f, z)], side(1));
      area([at(a, e, z), at(b, e, z), at(b, f, z), at(a, f, z)], mix(tint(0), tint(0), 0));
    }
    g.font = `500 ${Math.max(14, S * 0.3)}px ${getComputedStyle(c).fontFamily}`;
    g.fillStyle = "#6b7390";
    g.textAlign = "right";
    MONTHS.forEach((m, n) => { const [x, y] = at(n * 2 + 1, M + 1, 0); g.fillText(t(m), x, y + 14); });
    if (wide) { g.textAlign = "left"; PLACES.forEach((p, n) => { const [x, y] = at(N + 0.9, n + 0.5, 0); g.fillText(t(p), x, y + 6); }); }

    const [i, j] = cells[on], top = order.find((o) => o.n === on)!, [x, y] = at(i + 0.5, j + 0.5, top.z);
    tag.current!.style.transform = `translate(${clamp(x, 100, W - 100)}px, ${y - S * 0.45}px) translate(-50%, -100%)`;
    const words = `${t(PLACES[j])}, ${t(MONTHS[Math.floor(i / 2)])}`, amount = show(set, value(set, i, j));
    if (tag.current!.dataset.for !== words + amount) { tag.current!.dataset.for = words + amount; tag.current!.children[0].textContent = words; tag.current!.children[1].textContent = amount; }
    s.sum = s.was + (SUMS[set] - s.was) * (1 - (1 - clamp(s.since / 1.4)) ** 4);
    figure.current!.textContent = show(set, set === 0 ? Math.round(s.sum / 500) * 500 : Math.round(s.sum));
  };
  useLoop(root, live && !still, draw);
  // Without motion, or while it is paused, it is drawn once for each choice.
  useEffect(() => {
    if (live && !still) return;
    const once = () => { sim.current.since = 9; draw(0); draw(0); };
    once();
    addEventListener("resize", once);
    return () => removeEventListener("resize", once);
  });

  return (
    <section ref={root} className="mk-see" data-tone="dark" aria-labelledby="mk-see-title"
      onPointerMove={(e) => { const r = canvas.current!.getBoundingClientRect(); sim.current.x = e.clientX - r.left; sim.current.y = e.clientY - r.top; }} onPointerLeave={() => { sim.current.x = -1; }}>
      <div className="mk-see-say">
        <h2 id="mk-see-title">{t("title")}</h2>
        <p>{t("text")}</p>
        <Choice label={t("choose")} items={[t("s1"), t("s2"), t("s3")]} value={set} onPick={setPicked} />
        <div className="mk-figure"><b ref={figure}>{show(set, SUMS[set])}</b><span>{t((["f1", "f2", "f3"] as const)[set])}</span></div>
      </div>
      <div className="mk-plot" aria-hidden><canvas ref={canvas} /><div ref={tag} className="mk-tag"><span /><b /></div></div>
    </section>
  );
}

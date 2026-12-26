"use client";
/*
 * The pinned part of the marketing page: loose parts of a day become the PBS window, then four buttons are pressed.
 * React decides which scene is on (a class change); one loop moves the window, the parts and the colour every frame.
 */
import { useTranslations } from "next-intl";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppWindow } from "./AppWindow";
import { startField, type Palette } from "./field";
import { isLate, LENGTH, stageAt, STOPS } from "./stage";

const PALE: Palette = ["#ffffff", "#86aeff", "#ff8557", "#ffd668"];
const COLOURS: Palette[] = [
  PALE,
  PALE,
  ["#0b0817", "#45173a", "#f2643f", "#ffc9a8"],
  ["#f6f2ea", "#eed3a6", "#f0a262", "#ffffff"],
  ["#060b22", "#1335a8", "#5590ff", "#d6e4ff"],
  ["#04150f", "#0a5a42", "#43c08f", "#dcf6e6"],
];
/** Where the window stands in each scene: x and y in hundredths of the window size, then size and turn. */
type Camera = [x: number, y: number, size: number, rx: number, ry: number];
const WIDE: Camera[] = [[0, 0, 1, 0, 0], [0, 10, 0.86, 9, 0], [14, 1, 0.84, 4, -12], [15.5, 1, 0.86, 2, 9], [14, 1, 0.85, 4, -9], [14, 1, 0.84, 2, -190]];
const TALL: Camera[] = [[0, 0, 1, 0, 0], [0, 14, 1, 6, 0], [0, 14, 1, 3, -5], [0, 14, 1, 2, 4], [0, 14, 1, 3, -4], [0, 14, 1, 2, -184]];

/** Where the loose parts float around the headline, from its middle, in shares of the screen; in the order the window holds them. */
const FLOAT_WIDE = [[-0.3, 0.35], [-0.415, -0.27], [0.28, 0.37], [0.17, -0.385], [-0.12, -0.4], [0.41, 0.15], [-0.03, 0.415], [-0.43, 0.09], [0.42, -0.2]];
const FLOAT_TALL = [[-0.27, 0.33], [-0.27, -0.33], [0.27, 0.41], [0.3, -0.3], [-0.36, 0.25], [0.3, 0.29], [-0.2, 0.46], [-0.9, 0.2], [0.9, -0.2]];
const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (x * 6 - 15) + 10));
const lerp = (a: number, b: number, m: number) => a + (b - a) * m;
/** Position inside `root` from the layout, so turning or scaling the window changes nothing. */
function inside(el: HTMLElement, root: HTMLElement) {
  let x = 0, y = 0;
  for (let e: HTMLElement | null = el; e && e !== root; e = e.offsetParent as HTMLElement | null) (x += e.offsetLeft), (y += e.offsetTop);
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

export function Show({ still, paused, hero }: { still: boolean; paused: boolean; hero: ReactNode }) {
  const t = useTranslations("site.how"), app = useTranslations("site.app");
  const section = useRef<HTMLElement>(null), win = useRef<HTMLDivElement>(null), promise = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const hold = useRef(paused);
  const [step, setStep] = useState(0), [late, setLate] = useState(false), [ready, setReady] = useState(false), [size, setSize] = useState(0);
  useEffect(() => void (hold.current = paused), [paused]);

  useEffect(() => {
    const root = section.current!, w = win.current!, field = startField(canvas.current!);
    let parts: { el: HTMLElement; x: number; y: number; k: number; dx: number; dy: number; a: number; quiet: boolean; far: boolean }[] = [];
    let W = 0, H = 0, s = -1, last = 0, before = performance.now(), time = 0, arrive = still ? 1 : 0, frame = 0, shown = -1, wasLate = false;
    const ptr = { x: 0, y: 0, tx: 0, ty: 0 };

    const measure = () => {
      W = innerWidth;
      H = root.querySelector<HTMLElement>(".mk-stage")!.offsetHeight;
      field?.resize();
      const left = (W - w.offsetWidth) / 2, top = (H - w.offsetHeight) / 2;
      const els = [...w.querySelectorAll<HTMLElement>("[data-piece]")].filter((e) => e.offsetWidth);
      const floats = W < H ? FLOAT_TALL : FLOAT_WIDE;
      let place = 0;
      parts = els.map((el, n) => {
        // Words and menu lines wait for the window; two of the others lie behind, out of focus.
        const r = inside(el, w), a = n * 2.39996 + 0.6, quiet = el.matches("h4, .pw-h1, .pw-brand, .pw-nav"), at = quiet ? 0 : place++, far = at === 4 || at === 7;
        const [x, y] = floats[at] ?? floats[0], k = Math.min(1.35, ((W < 700 ? 150 : 280) * (far ? 0.82 : 1)) / r.w);
        return { el, a, k, quiet, far, x: (0.5 + x) * W, y: (0.5 + y) * H, dx: left + r.x + r.w / 2, dy: top + r.y + r.h / 2 };
      });
      setSize(W * 10000 + H);
      setReady(true);
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const box = root.getBoundingClientRect();
      if (box.bottom < 0 || !W) return;
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      if (!hold.current && !still) time += dt;
      arrive = Math.min(1, arrive + Math.min(0.2, (now - before) / 1000) / 1.7);
      before = now;
      const y = -box.top / H, target = stageAt(y);
      s = still ? Math.round(target) : s < 0 || Math.abs(target - s) > 1.6 ? target : lerp(s, target, 1 - Math.exp(-dt * 8));
      const near = Math.round(s), l = isLate(y) && Math.abs(s - near) < 0.05;
      if (near !== shown) setStep((shown = near));
      if (l !== wasLate) setLate((wasLate = l));

      const a = Math.min(COLOURS.length - 1, Math.floor(s)), b = Math.min(COLOURS.length - 1, a + 1), m = ease(s - a);
      const cams = W > 1100 ? WIDE : TALL, cam = cams[a].map((v, n) => lerp(v, cams[b][n], m));
      const spread = Math.min(1, Math.max(0, (s - a - 0.12) / 0.62)); // the colour is there before the words are
      root.dataset.paint = String(spread > 0.42 ? b : a);
      root.toggleAttribute("data-moving", s > 1 && Math.abs(s - near) > 0.13);
      ptr.x += (ptr.tx - ptr.x) * (1 - Math.exp(-dt * 6));
      ptr.y += (ptr.ty - ptr.y) * (1 - Math.exp(-dt * 6));
      const lean = still ? 0 : 3.2 * Math.min(1, s);
      w.style.transform = `translate3d(${(cam[0] * W) / 100}px, ${(cam[1] * H) / 100}px, 0) rotateX(${cam[3] - ptr.y * lean}deg) rotateY(${cam[4] + ptr.x * lean}deg) scale(${cam[2]})`;
      w.style.setProperty("--whole", String(ease((s - 0.55) / 0.4)));

      const from = 2.4 - 1.4 * (1 - (1 - arrive) ** 4);
      if (s < 1.02 || shown === -1) {
        parts.forEach((p, n) => {
          const e = still ? Math.round(s) : ease(Math.min(1, Math.max(0, s * 1.45 - (n / parts.length) * 0.45))), o = 1 - e;
          const x = (W / 2 + (p.x - W / 2) * from + Math.sin(time * 0.5 + p.a) * 14 + ptr.x * (n % 3 + 1) * 16 - p.dx) * o;
          const yy = (H / 2 + (p.y - H / 2) * from + Math.cos(time * 0.42 + p.a * 2) * 16 + ptr.y * (n % 3 + 1) * 12 - p.dy) * o;
          p.el.style.transform = o < 0.001 ? "" : `translate(${x}px, ${yy}px) perspective(900px) translateZ(${o * ((n % 4) * 60 - 90) + Math.sin(e * Math.PI) * 200}px) rotateX(${o * Math.sin(p.a * 3) * 14}deg) rotateY(${o * Math.cos(p.a * 2) * 24 + Math.sin(e * Math.PI) * 30}deg) rotateZ(${o * Math.sin(p.a * 5) * 6}deg) scale(${lerp(p.k, 1, e)})`;
          p.el.style.opacity = String((p.quiet ? e : 1) * arrive);
          p.el.style.filter = p.far && o > 0.02 ? `blur(${(o * 2.5).toFixed(1)}px)` : "";
        });
      }
      const gone = Math.min(1, s * 2.3);
      promise.current!.style.opacity = String(1 - gone);
      promise.current!.style.transform = `perspective(1000px) translate3d(0, ${-gone * 40}px, ${-gone * 260}px)`;
      promise.current!.style.visibility = gone >= 1 ? "hidden" : "";

      const press = a >= 1 ? w.querySelector<HTMLElement>(`[data-screen="${a}"] [data-press]`)?.getBoundingClientRect() : undefined;
      const stage = canvas.current!.getBoundingClientRect();
      field?.draw(COLOURS[a], COLOURS[b], spread, press?.width ? { x: press.left + press.width / 2 - stage.left, y: press.top + press.height / 2 - stage.top } : { x: W / 2, y: H / 2 }, still ? 12 : time + 12, 1 - Math.min(1, Math.max(0, s - 1)));
    };

    const move = (e: PointerEvent) => e.pointerType !== "touch" && Object.assign(ptr, { tx: e.clientX / innerWidth - 0.5, ty: e.clientY / innerHeight - 0.5 });
    const seen = new ResizeObserver(measure);
    seen.observe(root.querySelector(".mk-stage")!);
    document.fonts?.ready.then(measure);
    addEventListener("pointermove", move, { passive: true });
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      removeEventListener("pointermove", move);
    };
  }, [still]);

  // The three tasks and the pointer stand where the screen that is on has a place for them.
  useLayoutEffect(() => {
    const w = win.current!, screen = w.querySelector<HTMLElement>(`[data-screen="${step}"]`);
    w.querySelectorAll<HTMLElement>(".pw-fly").forEach((el, n) => {
      const slot = screen?.querySelector<HTMLElement>(`[data-slot="${n}"]`);
      if (!slot) return;
      const r = inside(slot, w);
      el.style.transform = `translate(${r.x}px, ${r.y}px)`;
    });
    const press = late && screen?.querySelector<HTMLElement>("[data-press]"), r = press ? inside(press, w) : null;
    w.querySelector<HTMLElement>(".pw-pointer")!.style.transform = r ? `translate(${r.x + r.w * 0.6}px, ${r.y + r.h * 0.6}px)` : `translate(${w.offsetWidth * 0.52}px, ${w.offsetHeight * 0.62}px)`;
  }, [step, late, size]);

  const go = (n: number) => scrollTo({ top: section.current!.offsetTop + STOPS[n].from * innerHeight + 4, behavior: still ? "auto" : "smooth" });
  return (
    <section ref={section} id="how" className="mk-show" style={{ height: `${LENGTH * 100}vh` }} data-step={step} data-ready={ready} aria-label={t("label")}>
      <div className="mk-stage">
        <canvas ref={canvas} className="mk-field" aria-hidden />
        <div ref={promise} className="mk-promise">{hero}</div>
        <div className="mk-says">
          <div className="mk-say mk-say-all" data-on={step === 1}><h2>{t("allTitle")}</h2><p>{t("allText")}</p></div>
          {([1, 2, 3, 4] as const).map((n) => <div key={n} className="mk-say" data-on={step === n + 1}><h2>{t(`t${n}`)}</h2><p>{t(`p${n}`)}</p></div>)}
        </div>
        <div className="mk-room" aria-hidden>
          <div ref={win} className="mk-win" data-step={step} data-late={late}>
            <AppWindow step={step} />
            <div className="pw-over">
              {(["a1", "a2", "a3"] as const).map((k) => <span key={k} className="pw-fly">{app(k)}</span>)}
              <span className="pw-pointer" key={`${step}${late}`} data-press={late && step > 0 && step < 5}>
                <svg width="26" height="28" viewBox="0 0 26 28"><path d="M3 2.5 22.5 14l-8.6 2.2L9.6 24 3 2.5Z" fill="#111" stroke="#fff" strokeWidth="2" strokeLinejoin="round" /></svg>
              </span>
            </div>
          </div>
        </div>
        <ol className="mk-steps" data-on={step > 1}>
          {([1, 2, 3, 4] as const).map((n) => <li key={n}><button type="button" aria-current={step === n + 1 ? "step" : undefined} data-past={step > n + 1} onClick={() => go(n + 1)}>{t(`b${n}`)}</button></li>)}
        </ol>
      </div>
    </section>
  );
}

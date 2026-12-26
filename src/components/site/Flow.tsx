"use client";
/*
 * Automation, shown at work: a pointer connects the steps, then orders run through the workflow without end and take the
 * branch the visitor's own limit sends them to. "Test with a row" answers like the app's (src/server/workflow-actions.ts).
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { IconInbox, IconMessage, IconPlay } from "@/components/ui/icons";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { BUILD, ENDS, leaves, ORDERS, TALL, WIDE, type Line, type Order, type Step } from "./workflow";
import { useLoop } from "./loop";

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const POOL = 12, DRAW = 0.6, EVERY = 1.15;
const WAIT: Record<Step, number> = { start: 0, gate: 0.35, approval: 0.95, task: 0.45, accounts: 0, sales: 0 };
type Token = { order: Order; line: Line; gone: number; wait: number; at: Step | null; test: boolean };

export function Flow({ still, live }: { still: boolean; live: boolean }) {
  const t = useTranslations("site.auto");
  const box = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [limit, setLimit] = useState(50_000);
  const [rows, setRows] = useState<Order[]>([ORDERS[7], ORDERS[1]]);
  const [last, setLast] = useState<{ n: number; amount: number } | null>(null);
  const [says, setSays] = useState("");
  const L = tall ? TALL : WIDE;
  const sim = useRef({ built: 0, next: 0, n: 0, tokens: Array<Token | null>(POOL).fill(null) });
  const testing = says !== "" && says !== t("note");

  useEffect(() => {
    const q = matchMedia("(max-width: 1100px)"), set = () => { setTall(q.matches); sim.current.tokens.fill(null); };
    set();
    q.addEventListener("change", set);
    return () => q.removeEventListener("change", set);
  }, []);

  const line = (id: Line) => box.current!.querySelector<SVGPathElement>(`[data-line="${id}"]`)!;
  const arrive = (step: Step) => {
    const ring = box.current!.querySelector(`[data-step="${step}"] .mk-ripple`);
    ring?.animate([{ scale: 0.7, opacity: 0.9 }, { scale: 1.7, opacity: 0 }], { duration: 700, easing: "cubic-bezier(.16,1,.3,1)" });
  };

  useLoop(box, live && !still, (dt) => {
    const s = sim.current, el = box.current!;
    // 1. The pointer draws one connection after the other; a step appears when its connection reaches it.
    if (s.built < BUILD.length + 0.6) {
      s.built += dt / DRAW;
      BUILD.forEach((id, n) => { line(id).style.strokeDashoffset = String(1.02 * (1 - Math.min(1, Math.max(0, s.built - n)))); });
      const shown = new Set<Step>(["start", ...BUILD.slice(0, Math.floor(s.built + 0.12)).map((id) => ENDS[id])]);
      el.querySelectorAll<SVGGElement>("[data-step]").forEach((g) => { g.dataset.on = String(shown.has(g.dataset.step as Step)); });
      const now = Math.min(BUILD.length - 1, Math.floor(s.built)), p = line(BUILD[now]), k = Math.min(1, s.built - now), at = p.getPointAtLength(p.getTotalLength() * (1 - (1 - k) ** 3));
      const hand = el.querySelector<SVGGElement>(".mk-hand")!;
      hand.setAttribute("transform", `translate(${at.x} ${at.y})`);
      hand.style.opacity = s.built < BUILD.length ? "1" : "0";
      el.dataset.built = String(s.built >= BUILD.length);
      return;
    }
    // 2. Orders come in; while a test runs, only the test record does.
    s.next -= dt;
    if (s.next <= 0 && !s.tokens.some((o) => o?.test)) {
      const free = s.tokens.indexOf(null);
      if (free >= 0) { s.tokens[free] = { order: ORDERS[s.n++ % ORDERS.length], line: "in", gone: 0, wait: 0, at: null, test: false }; arrive("start"); }
      s.next = EVERY;
    }
    const pace = tall ? 170 : 330;
    s.tokens.forEach((o, n) => {
      const g = el.querySelector<SVGGElement>(`[data-token="${n}"]`)!;
      g.style.opacity = o ? "1" : "0";
      if (!o) return;
      const p = line(o.line), long = p.getTotalLength();
      if (o.at) {
        o.wait -= dt;
        if (o.wait <= 0) {
          const way = leaves(o.at, o.order, limit);
          if (way) { o.line = way; o.gone = 0; o.at = null; } else s.tokens[n] = null;
        }
      } else {
        o.gone += dt * pace;
        if (o.gone >= long) {
          const step = (o.at = ENDS[o.line]);
          o.wait = WAIT[step];
          arrive(step);
          if (o.test) setSays(step === "gate" ? t(o.order.amount > limit ? "yes" : "no") : step === "approval" ? t("ask") : step === "task" ? t("would") : t("note"));
          else if (step === "task") setRows((r) => [o.order, ...r].slice(0, 3));
          else if (step === "accounts") setLast({ n: s.n * 20 + n, amount: o.order.amount });
        }
      }
      const at = line(o.line).getPointAtLength(Math.min(o.gone, line(o.line).getTotalLength()));
      g.setAttribute("transform", `translate(${at.x} ${at.y})`);
      g.dataset.kind = o.test ? "test" : o.line === "rejected" ? "no" : o.line === "approved" ? "yes" : "";
      g.querySelector("text")!.textContent = inr.format(o.order.amount);
    });
  });

  const test = () => {
    const s = sim.current;
    s.built = Math.max(s.built, BUILD.length + 0.6);
    BUILD.forEach((id) => { line(id).style.strokeDashoffset = "0"; });
    box.current!.querySelectorAll<SVGGElement>("[data-step]").forEach((g) => { g.dataset.on = "true"; });
    if (still) return setSays(`${t(ORDERS[0].amount > limit ? "ask" : "would")}. ${t("note")}`);
    box.current!.dataset.built = "true";
    box.current!.querySelector<SVGGElement>(".mk-hand")!.style.opacity = "0";
    s.tokens.fill(null);
    s.tokens[0] = { order: ORDERS[0], line: "in", gone: 0, wait: 0, at: null, test: true };
    arrive("start");
    setSays(t("starts"));
  };

  const step = (id: Step, label: string, body: React.ReactNode, r = 58) => (
    <g key={id} transform={`translate(${L.at[id].join(" ")})`}>
      <g data-step={id} data-on={still || id === "start"} className="mk-step">
        <circle className="mk-ripple" r={r + 6} />
        {body}
        <text className="mk-step-name" x={L.names[id][0]} y={L.names[id][1]} style={{ textAnchor: L.names[id][2] }}>{label}</text>
      </g>
    </g>
  );

  return (
    <section className="mk-auto" aria-labelledby="mk-auto-title" data-tone="light">
      <div className="mk-auto-say"><h2 id="mk-auto-title">{t("title")}</h2><p>{t("text")}</p></div>
      <div ref={box} className="mk-canvas">
        <svg viewBox={`0 0 ${L.size.join(" ")}`} role="img" aria-label={t("picture")}>
          <defs>
            <linearGradient id="mk-disc" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#33408a" /><stop offset="1" stopColor="#121a42" /></linearGradient>
            <linearGradient id="mk-lit" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#6d9aff" /><stop offset="1" stopColor="#2350e6" /></linearGradient>
            <linearGradient id="mk-warm" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#ffb48c" /><stop offset="1" stopColor="#f0703c" /></linearGradient>
          </defs>
          {BUILD.map((id) => <path key={id} className="mk-rail" d={L.lines[id]} />)}
          {BUILD.map((id) => <path key={id} data-line={id} className="mk-wire" pathLength={1} d={L.lines[id]} style={{ strokeDashoffset: still ? 0 : undefined }} />)}
          {BUILD.map((id, n) => <path key={id} className="mk-pulse" pathLength={1} d={L.lines[id]} style={{ animationDelay: `${n * -0.7}s` }} />)}
          {(Object.keys(L.words) as Line[]).map((id) => <text key={id} className="mk-word" x={L.words[id]![0]} y={L.words[id]![1]}>{t(`w_${id}` as "w_yes")}</text>)}

          {Array.from({ length: POOL }, (_, n) => <g key={n} data-token={n} className="mk-token" style={{ opacity: 0 }}><rect x={-58} y={-21} width={116} height={42} rx={21} /><text y={8} /></g>)}
          {step("start", t("n1"), <><circle r={58} className="mk-disc" /><g transform="translate(-22 -22)" color="#fff"><IconInbox size={44} /></g></>)}
          {step("gate", t("n2"), <><rect x={-68} y={-68} width={136} height={136} rx={24} transform="rotate(45)" fill="url(#mk-lit)" /><text className="mk-limit" y={9}>{inr.format(limit)}</text></>, 90)}
          {step("approval", t("n3"), <><circle r={66} className="mk-disc" /><text className="mk-face" y={18}>M</text><g className="mk-tick" transform="translate(48 -46)"><circle r={22} fill="#1fa875" stroke="#0a1030" strokeWidth={5} /><path d="M-9 0 L-3 7 L10 -7" /></g></>, 66)}
          {step("task", t("n4"), (
            <>
              <rect x={-118} y={-86} width={236} height={172} rx={12} fill="#fff" />
              <clipPath id="mk-rows"><rect x={-118} y={-86} width={236} height={172} rx={12} /></clipPath>
              <g clipPath="url(#mk-rows)">
                {rows.map((o, n) => (
                  <g key={`${o.amount}-${n === 0 ? last?.n ?? 0 : n}`} transform={`translate(0 ${-86 + n * 57})`}><g className={n === 0 ? "mk-land" : undefined}>
                    <rect x={-100} y={18} width={22} height={22} rx={5} fill="none" stroke="#9aa3b8" strokeWidth={2.5} />
                    <text className="mk-cell" x={-64} y={36}>{inr.format(o.amount)}</text>
                    <circle cx={92} cy={29} r={6} fill="#4d7dff" />
                    <path d="M-118 57 H118" stroke="#e4e7ee" strokeWidth={2} />
                  </g></g>
                ))}
              </g>
            </>
          ), 96)}
          {step("accounts", t("n5"), (
            <>
              <circle r={58} fill="#fff" />
              <g transform="translate(-28 -28) scale(2)"><ServiceLogo id="slack" size={28} decorative /></g>
              {last ? <g key={last.n} className="mk-bubble" transform={`translate(${L.bubble.join(" ")})`}><g><rect x={-62} y={-24} width={124} height={48} rx={24} /><text y={8}>{inr.format(last.amount)}</text></g></g> : null}
            </>
          ))}
          {step("sales", t("n6"), <><circle r={tall ? 50 : 58} className="mk-disc" /><g transform="translate(-22 -22)" color="#ffb48c"><IconMessage size={44} /></g></>)}

          <g className="mk-hand" style={{ opacity: 0 }}><path d="M0 0 L0 34 L9 26 L15 40 L22 37 L16 23 L28 23 Z" /></g>
        </svg>
      </div>
      <div className="mk-set">
        <label><span>{t("limit")} <b>{inr.format(limit)}</b></span><input type="range" style={{ "--k": `${((limit - 10_000) / 190_000) * 100}%` } as React.CSSProperties} min={10_000} max={200_000} step={5_000} value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></label>
        <button type="button" className="mk-button" onClick={test} disabled={testing}><IconPlay size={18} /> {t("test")}</button>
        <span role="status">{says ? <><b>{t("row", { amount: inr.format(ORDERS[0].amount) })}</b> {says}</> : null}</span>
      </div>
    </section>
  );
}

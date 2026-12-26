"use client";
/* The marketing page. What it says and why: docs/site/PLAN.md. All text: messages/en/site.json. */
import { useReducedMotion } from "motion/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { IconPause, IconPlay } from "@/components/ui/icons";
import { LogoMark } from "@/components/ui/Logo";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Company } from "./Company";
import { Easy } from "./Easy";
import { Own } from "./Own";
import { Show } from "./Show";
import { Silk } from "./Silk";
import type { Palette } from "./field";

const NIGHT: Palette = ["#060a1c", "#1c3fc4", "#ff8f5e", "#ffe0c4"];
const LINKS = ["google_meet", "slack", "google_drive", "whatsapp", "gmail", "github", "google_calendar"] as const;

export function Site({ className, demo }: { className: string; demo: string | null }) {
  const t = useTranslations("site");
  const still = Boolean(useReducedMotion());
  const [paused, setPaused] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // The bar at the top is light on dark parts and dark on light ones; below the story it has the colour of the section under it.
  useEffect(() => {
    const set = () => {
      const under = [...root.current!.querySelectorAll<HTMLElement>("[data-paint], [data-tone]")].filter((e) => { const r = e.getBoundingClientRect(); return r.top <= 36 && r.bottom > 36; }).at(-1);
      const nav = root.current!.querySelector<HTMLElement>(".mk-nav")!;
      nav.toggleAttribute("data-glass", !under?.dataset.paint);
      if (!under?.dataset.paint) nav.style.setProperty("--under", getComputedStyle(under ?? root.current!).backgroundColor);
      // One "Open PBS" at a time: the bar's own button waits while the first or the last screen shows one.
      root.current!.dataset.cta = String(under?.dataset.paint === "0" || root.current!.querySelector(".mk-end .mk-actions")!.getBoundingClientRect().top < innerHeight);
      root.current!.dataset.bar = under?.dataset.tone ?? (["2", "4", "5"].includes(under?.dataset.paint ?? "") ? "light" : "dark");
    };
    set();
    const steps = new MutationObserver(set);
    steps.observe(root.current!.querySelector(".mk-show")!, { attributeFilter: ["data-paint"] });
    addEventListener("scroll", set, { passive: true });
    return () => { steps.disconnect(); removeEventListener("scroll", set); };
  }, []);

  const book = demo ? <a className="mk-button mk-quiet" href={demo}>{t("nav.demo")}</a> : null;
  return (
    <div ref={root} className={`mk ${className}`} data-paused={paused} data-cta="true">
      <a className="mk-skip" href="#company">{t("nav.skip")}</a>
      <header className="mk-nav">
        <a href="#top" className="mk-brand" aria-label={t("nav.home")}><LogoMark size={30} /> PBS</a>
        <nav>
          {book}<a className="mk-button" href="/login">{t("nav.open")}</a>
          {still ? null : <button type="button" className="mk-pause" onClick={() => setPaused(!paused)} aria-label={t(paused ? "nav.play" : "nav.pause")} title={t(paused ? "nav.play" : "nav.pause")}>{paused ? <IconPlay size={18} /> : <IconPause size={18} />}</button>}
        </nav>
      </header>
      <main id="top">
        <Show
          still={still}
          paused={paused}
          hero={
            <>
              <h1><span>{t("hero.title1")}</span> <span>{t("hero.title2")}</span></h1>
              <p>{t("hero.text")}</p>
              <div className="mk-actions"><a className="mk-button" href="/login">{t("nav.open")}</a>{book}</div>
            </>
          }
        />

        <div id="company"><Company still={still} live={!paused} /></div>
        <Own />

        <Easy />

        <section className="mk-links" aria-labelledby="mk-links-title">
          <h2 id="mk-links-title">{t("links.title")}</h2>
          <ul className="mk-ring">
            {LINKS.map((id, n) => <li key={id} style={{ animationDelay: `${(-n / 8) * 36}s` }}><ServiceLogo id={id} size={28} /></li>)}
            <li style={{ animationDelay: `${(-7 / 8) * 36}s` }}><b>{t("links.tally")}</b></li>
          </ul>
        </section>

        <section className="mk-end" data-tone="light">
          <Silk palette={NIGHT} live={!still && !paused} />
          <div className="mk-record" aria-hidden><LogoMark size={64} /></div>
          <h2>{t("end.title")}</h2>
          <p>{t("end.text")}</p>
          <div className="mk-actions"><a className="mk-button" href="/login">{t("nav.open")}</a>{book}</div>
          <footer>{t("end.footer")}</footer>
        </section>
      </main>
    </div>
  );
}

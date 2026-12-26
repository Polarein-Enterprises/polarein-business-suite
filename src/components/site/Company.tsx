"use client";
/* Running the company from one place: find, automate, see, control. */
import { useInView } from "motion/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { IconMeetings, IconPage, IconSearch, IconTable, IconUsers } from "@/components/ui/icons";
import { Choice } from "./Choice";
import { Columns } from "./Columns";
import { Flow } from "./Flow";
import { useCycle } from "./loop";

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
type Motion = { still: boolean; live: boolean };

const KINDS = { client: IconUsers, meeting: IconMeetings, task: IconTable, page: IconPage };
const SEARCHES = [["client", "meeting", "task", "page"], ["task", "meeting", "page", "client"], ["page", "task", "meeting", "client"]] as const;
function Find({ still, live }: Motion) {
  const t = useTranslations("site.find");
  const ref = useRef<HTMLDivElement>(null), seen = useInView(ref, { amount: 0.4 });
  const [n, setN] = useState(0), [typed, setTyped] = useState(0);
  const word = t(`q${n + 1}` as "q1"), full = still || typed >= word.length;
  // It types a word, shows what is found, and goes on to the next one.
  useEffect(() => {
    if (still || !live || !seen) return;
    const id = setTimeout(() => { if (typed < word.length) return setTyped(typed + 1); setTyped(0); setN((n + 1) % SEARCHES.length); }, typed < word.length ? 110 : 3000);
    return () => clearTimeout(id);
  }, [still, live, seen, typed, n, word]);
  return (
    <section className="mk-part mk-find" data-tone="dark" aria-labelledby="mk-find-title">
      <div><h2 id="mk-find-title">{t("title")}</h2><p>{t("text")}</p></div>
      <div ref={ref} className="mk-search" aria-hidden>
        <div className="mk-box"><IconSearch size={28} /><span>{still ? word : word.slice(0, typed)}<i /></span></div>
        <div className="mk-hits">
          {full ? SEARCHES[n].map((kind, k) => {
            const Icon = KINDS[kind], parts = t(`r${n + 1}${k + 1}` as "r11").split(new RegExp(`(${word})`, "i"));
            return <div key={`${n}${k}`} className="mk-hit" style={{ "--n": k } as React.CSSProperties}><Icon size={24} /><span>{parts.map((s, i) => (i % 2 ? <mark key={i}>{s}</mark> : s))}</span><small>{t(kind)}</small></div>;
          }) : null}
        </div>
      </div>
    </section>
  );
}

const ORDERS = [["nova", 84500, 18], ["kiran", 126000, 22], ["nova", 32400, 15], ["orbit", 210000, 26]] as const;
function Control({ still, live }: Motion) {
  const t = useTranslations("site.control");
  const ref = useRef<HTMLDivElement>(null);
  const [role, setRole] = useState<number | null>(null);
  const turn = useCycle(ref, 3, 2400, live && !still && role === null), who = role ?? turn;
  return (
    <section className="mk-part mk-control" data-tone="light" aria-labelledby="mk-control-title">
      <div><h2 id="mk-control-title">{t("title")}</h2><p>{t("text")}</p></div>
      <div ref={ref}>
        <Choice label={t("who")} items={[t("w0"), t("w1"), t("w2")]} value={who} onPick={setRole} />
        <table data-who={who}>
          <thead><tr><th scope="col">{t("order")}</th><th scope="col">{t("client")}</th><th scope="col">{t("value")}</th><th scope="col" aria-hidden={who > 0}>{t("margin")}</th></tr></thead>
          <tbody>{ORDERS.map(([c, v, m], n) => <tr key={n} aria-hidden={who === 2 && c !== "nova"} data-gone={who === 2 && c !== "nova"}><td>{114 + n}</td><td>{t(c)}</td><td>{inr.format(v)}</td><td aria-hidden={who > 0}>{m}%</td></tr>)}</tbody>
        </table>
      </div>
    </section>
  );
}

export const Company = (m: Motion) => <><Find {...m} /><Flow {...m} /><Columns {...m} /><Control {...m} /></>;

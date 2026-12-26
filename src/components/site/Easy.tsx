"use client";
/* "Easy on the first day": the visitor uses PBS's own formula engine and its own column matching, not a film of them. */
import { useInView } from "motion/react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { IconMail } from "@/components/ui/icons";
import { compile, evaluate, isError, paint, toText, type FormulaProp } from "@/lib/formula";
import { defaultTarget } from "@/lib/import-mapping";

const ROWS = [["f1", 40, 85], ["f2", 500, 1.5], ["f3", 24, 60]] as const;
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2, minimumFractionDigits: 0 });

function Formula() {
  const t = useTranslations("site.easy");
  const [text, setText] = useState("qty * unit price");
  const props = [{ id: "q", name: t("fQty"), type: "number" }, { id: "p", name: t("fPrice"), type: "number" }].map((p) => ({ options: [], config: {}, ...p })) as FormulaProp[];
  const c = compile(text, props), issue = c.errors[0];
  const total = (q: number, p: number) => {
    if (!c.ast) return "";
    const v = evaluate(c.ast, { row: { id: "r", title: "", props: { q, p } }, props });
    return isError(v) ? "" : typeof v === "number" ? money.format(v) : toText(v);
  };
  return (
    <div className="mk-formula">
      <div>
        <h3>{t("f")}</h3>
        <p>{t("fText")}</p>
        <label htmlFor="mk-f">{t("fLabel")}</label>
        <div className="mk-input">
          <span aria-hidden>{paint(text).map((s, n) => <i key={n} data-kind={s.kind}>{text.slice(s.start, s.end)}</i>)}</span>
          <input id="mk-f" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="mk-f-says" />
        </div>
        <div id="mk-f-says" className="mk-f-says" role="status">
          {issue ? <span>{issue.message}</span> : null}
          {issue?.fix ? <button type="button" className="mk-button" onClick={() => setText(text.slice(0, issue.fix!.start) + issue.fix!.text + text.slice(issue.fix!.end))}>{t("fFix")}</button> : null}
        </div>
      </div>
      <table>
        <thead><tr><th scope="col">{t("fItem")}</th><th scope="col">{t("fQty")}</th><th scope="col">{t("fPrice")}</th><th scope="col">{t("fTotal")}</th></tr></thead>
        <tbody>{ROWS.map(([k, q, p], n) => <tr key={k}><td>{t(k)}</td><td>{q}</td><td>{money.format(p)}</td><td><b key={total(q, p)} style={{ animationDelay: `${n * 70}ms` }}>{total(q, p)}</b></td></tr>)}</tbody>
      </table>
    </div>
  );
}

function Excel() {
  const t = useTranslations("site.easy");
  const ref = useRef<HTMLDivElement>(null), on = useInView(ref, { amount: 0.6, once: true });
  const columns = [["xb1", "text"], ["xb2", "date"], ["xb3", "number"]].map(([k, type]) => ({ id: k, name: t(k as "xb1"), type: type as "text" }));
  const heads = (["xa2", "xa3", "xa1"] as const).map((k) => ({ k, to: columns.findIndex((c) => c.id === defaultTarget(t(k), columns)) }));
  return (
    <div>
      <h3>{t("x")}</h3>
      <p>{t("xText")}</p>
      <div ref={ref} className="mk-excel" data-on={on}>
        <div><small>{t("xFile")}</small>{heads.map((h) => <span key={h.k}>{t(h.k)}</span>)}</div>
        <svg viewBox="0 0 100 156" preserveAspectRatio="none" aria-hidden>
          {heads.map((h, n) => (h.to < 0 ? null : <path key={h.k} d={`M0 ${26 + n * 52} C50 ${26 + n * 52} 50 ${26 + h.to * 52} 100 ${26 + h.to * 52}`} />))}
        </svg>
        <div><small>{t("xTable")}</small>{columns.map((c) => <span key={c.id}>{c.name}</span>)}</div>
      </div>
    </div>
  );
}

export function Easy() {
  const t = useTranslations("site.easy");
  return (
    <section className="mk-easy" aria-labelledby="mk-easy-title">
      <h2 id="mk-easy-title">{t("title")}</h2>
      <Formula />
      <div className="mk-two">
        <Excel />
        <div>
          <h3>{t("s")}</h3>
          <p>{t("sText")}</p>
          <div className="mk-signin">
            <a href="/login"><ServiceLogo id="google" size={24} decorative /> {t("sGoogle")}</a>
            <a href="/login"><IconMail size={24} /> {t("sMail")}</a>
          </div>
        </div>
      </div>
    </section>
  );
}

/* The firm's own server, coming apart into its layers. */
import { useTranslations } from "next-intl";

export function Own() {
  const t = useTranslations("site.own");
  return (
    <section className="mk-part mk-own" data-tone="dark" aria-labelledby="mk-own-title">
      <div><h2 id="mk-own-title">{t("title")}</h2><p>{t("text")}</p></div>
      <div className="mk-stack" aria-hidden><div>{(["l1", "l2", "l3", "l4"] as const).map((k, n) => <span key={k} style={{ "--n": n } as React.CSSProperties}>{t(k)}</span>)}</div></div>
    </section>
  );
}

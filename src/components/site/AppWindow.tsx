/* The PBS window on the marketing page: the app's screens drawn small, with example data. Show.tsx moves it. */
import { useTranslations } from "next-intl";
import { IconCalendar, IconCheck, IconHome, IconInbox, IconLock, IconMeetings, IconMic, IconPage, IconShare, IconStop, IconTable, IconUsers } from "@/components/ui/icons";
import { LogoMark } from "@/components/ui/Logo";
import { ServiceLogo } from "@/components/ui/ServiceLogo";

const NAV = [["home", IconHome], ["inbox", IconInbox], ["meetings", IconMeetings], ["calendar", IconCalendar], ["tasks", IconTable], ["orders", IconTable], ["clients", IconUsers]] as const;
const ON = ["home", "home", "meetings", "meetings", "tasks", "tasks"];
const BARS = [38, 52, 44, 63, 58, 76, 70, 88, 82, 96];
/** Loudness of the example talk. */
const WAVE = Array.from({ length: 64 }, (_, n) => 18 + Math.round(Math.abs(Math.sin(n * 0.71) * Math.cos(n * 0.23 + 1)) * 82));

function Face({ name }: { name: "s1" | "s2" | "s3" | "dev" }) {
  const t = useTranslations("site.app");
  return <i className={`pw-face pw-${name}`} aria-hidden>{t(name)[0]}</i>;
}
/** Holds the place of a task that flies in (Show.tsx puts the moving one exactly here). */
const Slot = ({ n, text }: { n: number; text: string }) => <span className="pw-slot" data-slot={n}>{text}</span>;

export function AppWindow({ step }: { step: number }) {
  const t = useTranslations("site.app");
  const h = useTranslations("site.how");
  const on = (n: number) => ({ "data-screen": n, "data-on": step === n || (n === 1 && step === 0) });
  return (
    <>
      <div className="pw-front">
        <div className="pw-frame" />
        <aside className="pw-side">
          <div data-piece className="pw-brand"><LogoMark size={20} /> PBS</div>
          {NAV.map(([k, Icon]) => <div key={k} data-piece className="pw-nav" data-here={ON[step] === k}><Icon size={17} /> {t(k)}</div>)}
        </aside>

        <section className="pw-screen pw-home" {...on(1)}>
          <header>
            <b data-piece className="pw-h1">{t("hello")}</b>
            <span data-piece data-press className="pw-btn pw-red"><IconMic size={16} /> {h("b1")}</span>
          </header>
          <div className="pw-day">
            <div data-piece className="pw-meet"><b>{t("m1")}</b><small>11:00</small><ServiceLogo id="google_meet" size={20} decorative /></div>
            <div data-piece className="pw-meet pw-m2"><b>{t("m2")}</b><small>14:30</small></div>
            <div data-piece className="pw-meet pw-m3"><b>{t("m3")}</b><small>16:00</small><ServiceLogo id="google_calendar" size={20} decorative /></div>
          </div>
          <div className="pw-cols">
            <div>
              <h4 data-piece>{t("myTasks")}</h4>
              {(["k1", "k2", "k3"] as const).map((k, n) => (
                <div key={k} data-piece className="pw-todo"><i className="pw-check" data-done={n === 0}>{n === 0 ? <IconCheck size={11} strokeWidth={2.4} /> : null}</i><span>{t(k)}</span><em className={`pw-tag pw-is-${(["done", "doing", "todo"] as const)[n]}`}>{t((["done", "doing", "todo"] as const)[n])}</em></div>
              ))}
              <div data-piece className="pw-file"><ServiceLogo id="google_drive" size={20} decorative /> {t("file")}</div>
            </div>
            <div data-piece className="pw-chart">
              <h4>{t("chart")}</h4>
              <div>{BARS.map((v, n) => <i key={n} style={{ height: `${v}%` }} />)}</div>
            </div>
          </div>
        </section>

        <section className="pw-screen pw-talk" {...on(2)}>
          <header><b className="pw-h1">{t("m1")}</b><span className="pw-live">{t("recording")}</span></header>
          <div className="pw-wave" aria-hidden>{WAVE.map((v, n) => <i key={n} style={{ height: `${v}%`, animationDelay: `${-n * 0.13}s` }} />)}</div>
          {([["s1", "l1", -1], ["s2", "l2", 0], ["s3", "l3", 1], ["s1", "l4", 2]] as const).map(([who, line, n]) => (
            <p key={line} className="pw-line"><Face name={who} /><span><b>{t(who)}</b>{n < 0 ? t(line) : <mark data-slot={n}>{t(line)}</mark>}</span></p>
          ))}
          <span data-press className="pw-btn pw-red pw-stop"><IconStop size={16} /> {h("b2")}</span>
        </section>

        <section className="pw-screen pw-notes" {...on(3)}>
          <header><b className="pw-h1">{t("notes")}</b><span className="pw-chip"><IconCheck size={13} strokeWidth={2.2} /> {t("deleted")}</span></header>
          <h4>{t("decided")}</h4>
          <p className="pw-text">{t("decision")}</p>
          <h4>{t("actions")}</h4>
          {([["a1", "s2", "fri"], ["a2", "s3", "thu"], ["a3", "dev", "tue"]] as const).map(([a, who, day], n) => (
            <div key={a} className="pw-act"><i className="pw-check" /><Slot n={n} text={t(a)} /><span className="pw-meta">{n === 2 ? <em className="pw-chip">{t("already")}</em> : null}<Face name={who} /><small>{t(day)}</small></span></div>
          ))}
          <h4>{t("open")}</h4>
          <p className="pw-text">{t("question")}</p>
          <span data-press className="pw-btn pw-blue pw-stop"><IconTable size={16} /> {h("b3")}</span>
        </section>

        <section className="pw-screen pw-table" {...on(4)}>
          <header><b className="pw-h1">{t("tasks")}</b><span data-press className="pw-btn pw-blue"><IconShare size={16} /> {h("b4")}</span></header>
          <div className="pw-row pw-head"><span>{t("task")}</span><span>{t("owner")}</span><span>{t("due")}</span><span>{t("status")}</span><span><IconLock size={12} /> {t("cost")}</span></div>
          {([["k1", "s1", "mon", "done", "₹1,20,000"], ["a3", "dev", "tue", "todo", "₹2,400"], ["k2", "s3", "tue", "doing", "₹0"], ["a1", "s2", "fri", "todo", "₹84,500", 0], ["a2", "s3", "thu", "todo", "₹650", 1], ["k3", "dev", "mon", "todo", "₹3,800"]] as const).map(([k, who, day, status, cost, slot]) => (
            <div key={k} className="pw-row" data-new={slot !== undefined}>
              <span>{k === "a3" ? <Slot n={2} text={t(k)} /> : slot !== undefined ? <Slot n={slot} text={t(k)} /> : t(k)}</span>
              <span><Face name={who} /> {t(who)}</span><span>{t(day)}</span><span><em className={`pw-tag pw-is-${status}`}>{t(status)}</em></span><span>{cost}</span>
            </div>
          ))}
        </section>
      </div>

      <div className="pw-back" data-on={step === 5}>
        <div className="pw-bar">{t("viewAs")}</div>
        <div className="pw-client">
          <b className="pw-h1">{t("clientHello")}</b>
          <div className="pw-crow"><IconPage size={22} /><strong>{t("a1")}</strong><span>{t("clientStatus")}</span></div>
          <p>{t("clientNote")}</p>
        </div>
      </div>
    </>
  );
}

"use client";

/* 7.3 phase B: the video platform of a new meeting, the split-button menu and the Start dialog's select share these. */
import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui/cx";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { InfoTip } from "@/components/ui/InfoTip";
import { Tooltip } from "@/components/ui/Tooltip";
import { updateSettings } from "@/server/settings-actions";
import { PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import type { Tr } from "../words";

export type PlatformState = { id: PlatformId; label: string; state: "ready" | "needs_key" | "needs_connection"; hint: string };
const ORDER: PlatformId[] = ["google_meet", "teams", "zoom", "webex", "jitsi", "other"];
export type PlatformChoice = PlatformId | "none";

/** `t` is `useTranslations("meetings.platform")`. */
export const stateText = (p: PlatformState, t: Tr) => (p.state === "ready" ? t("state.ready") : p.state === "needs_connection" ? t("state.connect") : t("state.addKey"));

/** The person's platform: their own choice (kept on their account), else the organisation's default; both arrive as `initial`. */
export function usePlatformChoice(initial: PlatformChoice): [PlatformChoice, (p: PlatformChoice) => void] {
  const [p, setP] = useState<PlatformChoice>(initial);
  return [p, (v) => (setP(v), void updateSettings({ "meetings.platform": v }))];
}

/** The platforms as logo-only choices: the name is each one's accessible name and tooltip; "needs a key / connection" shows as a dot. */
export function PlatformSelect({ value, onChange, platforms, id }: { value: PlatformChoice; onChange: (p: PlatformChoice) => void; platforms: PlatformState[]; id?: string }) {
  const t = useTranslations("meetings.platform");
  return (
    <div id={id} role="radiogroup" aria-label={t("label")} style={{ "--n": platforms.length } as React.CSSProperties} className="grid w-full grid-cols-4 gap-1.5 sm:[grid-template-columns:repeat(var(--n),1fr)]">
      {[...platforms].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)).map((p) => {
        const name = p.id === "other" ? t("otherLink") : PLATFORM_LABEL[p.id];
        const full = p.state === "ready" ? name : `${name} (${stateText(p, t).toLowerCase()})`;
        const on = value === p.id;
        return (
          <Tooltip key={p.id} content={full}>
            <button type="button" role="radio" aria-checked={on} aria-label={full} onClick={() => onChange(p.id)} className={cx("relative flex h-14 w-full min-w-0 items-center justify-center rounded-sm border px-2", on ? "border-(--accent-mark) bg-accent-soft ring-1 ring-(--accent-mark)" : "border-line-input hover:bg-hover")}>
              <ServiceLogo id={SERVICE_FOR[p.id]} size={28} decorative className="max-w-full" />
              {p.state === "ready" ? null : <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-ink-3" />}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** What to do when the chosen platform isn't ready: a small logo link-button, the detail in its tooltip; nothing for ready platforms. */
export function PlatformNote({ choice, platforms, isAdmin }: { choice: PlatformChoice; platforms: PlatformState[]; isAdmin: boolean }) {
  const t = useTranslations("meetings.platform");
  const p = platforms.find((x) => x.id === choice);
  if (!p || p.state === "ready") return null;
  const cls = "inline-flex h-8 items-center gap-1.5 rounded-sm border border-line-input px-2.5 text-sm font-medium text-accent-text hover:bg-hover";
  const logo = <ServiceLogo id={SERVICE_FOR[p.id]} size={16} decorative />;
  if (p.state === "needs_connection") {
    const who = p.id === "webex" ? "webex" : "google";
    return (
      <Tooltip content={t("connectTip", { label: p.label })}>
        <a href={`/api/connections/${who}?return=${encodeURIComponent("/meetings")}`} className={cls}>
          {logo}{t("connect")}
        </a>
      </Tooltip>
    );
  }
  if (!isAdmin) return <InfoTip text={t("notSetUp", { label: p.label })} />;
  return (
    <Tooltip content={t("addKeyTip", { label: p.label })}>
      <Link href="/settings/organisation/keys" className={cls}>
        {logo}{t("setUp")}
      </Link>
    </Tooltip>
  );
}

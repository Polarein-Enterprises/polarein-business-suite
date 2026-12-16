"use client";

/* 7.3 phase B: the video platform of a new meeting, the split-button menu and the Start dialog's select share these. */
import Link from "next/link";
import { useState } from "react";
import { cx } from "@/components/ui/cx";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { updateSettings } from "@/server/settings-actions";
import { PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";

export type PlatformState = { id: PlatformId; label: string; state: "ready" | "needs_key" | "needs_connection"; hint: string };
export type PlatformChoice = PlatformId | "none";

export const stateText = (p: PlatformState) => (p.state === "ready" ? "Ready" : p.state === "needs_connection" ? "Connect" : "Add key");

/** The person's platform: their own choice (kept on their account), else the organisation's default; both arrive as `initial`. */
export function usePlatformChoice(initial: PlatformChoice): [PlatformChoice, (p: PlatformChoice) => void] {
  const [p, setP] = useState<PlatformChoice>(initial);
  return [p, (v) => (setP(v), void updateSettings({ "meetings.platform": v }))];
}

/** The platforms as logo-only choices: the name is each one's accessible name and tooltip; "needs a key / connection" shows as a dot. */
export function PlatformSelect({ value, onChange, platforms, id }: { value: PlatformChoice; onChange: (p: PlatformChoice) => void; platforms: PlatformState[]; id?: string }) {
  return (
    <div id={id} role="radiogroup" aria-label="Video platform" className="flex flex-wrap gap-1.5">
      {platforms.map((p) => {
        const name = PLATFORM_LABEL[p.id];
        const full = p.state === "ready" ? name : `${name} (${stateText(p).toLowerCase()})`;
        const on = value === p.id;
        return (
          <Tooltip key={p.id} content={full}>
            <button type="button" role="radio" aria-checked={on} aria-label={full} onClick={() => onChange(p.id)} className={cx("relative inline-flex h-11 min-w-11 items-center justify-center rounded-sm border px-2.5 min-[768px]:h-8 min-[768px]:min-w-9", on ? "border-(--accent-mark) bg-hover" : "border-line-input hover:bg-hover")}>
              <ServiceLogo id={SERVICE_FOR[p.id]} size={20} decorative />
              {p.state === "ready" ? null : <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-ink-3" />}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** What to do when the chosen platform isn't ready; nothing for ready platforms. */
export function PlatformNote({ choice, platforms, isAdmin }: { choice: PlatformChoice; platforms: PlatformState[]; isAdmin: boolean }) {
  const p = platforms.find((x) => x.id === choice);
  if (!p || p.state === "ready") return null;
  const link = "font-medium text-accent underline-offset-4 hover:underline";
  return (
    <p className="text-sm text-ink-3">
      {p.state === "needs_connection" ? (
        <>
          <a href={`/api/connections/${p.id === "webex" ? "webex" : "google"}?return=${encodeURIComponent("/meetings")}`} className={cx(link, "inline-flex items-center gap-1.5")}>
            <ServiceLogo id={p.id === "webex" ? "webex" : "google"} size={16} decorative />
            Connect {p.id === "webex" ? "Webex" : "Google"}
          </a>
          <span className="sr-only"> to create {p.label} links</span>
        </>
      ) : (
        <>
          {isAdmin ? (
            <>
              Add your {p.label} key in{" "}
              <Link href="/settings/organisation/keys" className={link}>
                Settings ▸ Keys &amp; connections
              </Link>
              .
            </>
          ) : (
            <>{p.label} isn&rsquo;t set up. Ask an admin to add its key in Settings ▸ Keys &amp; connections.</>
          )}{" "}
          Without it the meeting is created with no link.
        </>
      )}
    </p>
  );
}

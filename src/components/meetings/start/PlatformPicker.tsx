"use client";

/* 7.3 phase B: the video platform of a new meeting, the split-button menu and the Start dialog's select share these. */
import Link from "next/link";
import { useEffect, useState } from "react";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { PLATFORM_IDS, PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";

export type PlatformState = { id: PlatformId; label: string; state: "ready" | "needs_key" | "needs_connection"; hint: string };
export type PlatformChoice = PlatformId | "none";
const KEY = "pbs.meetingPlatform";

export const stateText = (p: PlatformState) => (p.state === "ready" ? "Ready" : p.state === "needs_connection" ? "Connect" : "Add key");

/**
 * The person's platform: their last choice on this browser, else the organisation's default.
 * ponytail: per browser (localStorage), not per account; move to a users column if it must follow the person across devices.
 */
export function usePlatformChoice(orgDefault: PlatformId): [PlatformChoice, (p: PlatformChoice) => void] {
  const [p, setP] = useState<PlatformChoice>(orgDefault);
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    if (saved === "none" || (PLATFORM_IDS as readonly string[]).includes(saved ?? "")) setP(saved as PlatformChoice);
  }, []);
  return [p, (v) => (setP(v), localStorage.setItem(KEY, v))];
}

export function PlatformSelect({ value, onChange, platforms, id }: { value: PlatformChoice; onChange: (p: PlatformChoice) => void; platforms: PlatformState[]; id?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as PlatformChoice)} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
      {platforms.map((p) => (
        <option key={p.id} value={p.id}>
          {PLATFORM_LABEL[p.id]}
          {p.state === "ready" ? "" : ` (${stateText(p).toLowerCase()})`}
        </option>
      ))}
      <option value="none">No video link (in person)</option>
    </select>
  );
}

/** What to do when the chosen platform isn't ready; nothing for ready platforms. */
export function PlatformNote({ choice, platforms, isAdmin }: { choice: PlatformChoice; platforms: PlatformState[]; isAdmin: boolean }) {
  const p = platforms.find((x) => x.id === choice);
  if (!p) return <p className="text-sm text-ink-3">No link is created. Add one later from the meeting page.</p>;
  if (p.state === "ready") return <p className="text-sm text-ink-3">A {p.label} link is created with the meeting and can be shared.</p>;
  const link = "font-medium text-accent-text underline-offset-4 hover:underline";
  return (
    <p className="text-sm text-ink-3">
      {p.state === "needs_connection" ? (
        <>
          {p.label} needs your account.{" "}
          <a href={`/api/connections/google?return=${encodeURIComponent("/meetings")}`} className={link}>
            Connect Google
          </a>
          . Without it the meeting is created with no link.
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

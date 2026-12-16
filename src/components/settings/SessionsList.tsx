"use client";

/* Settings ▸ Sessions and devices: every active session of the signed-in email, this browser first. */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { timeAgo } from "@/lib/teamspace";
import { logOutOtherSessions, logOutSession, type SessionRow } from "@/server/session-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const KIND = { desktop: "Computer", phone: "Phone", tablet: "Tablet" } as const;

export function SessionsList({ rows }: { rows: SessionRow[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = rows.filter((r) => !r.current).length;

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? "Couldn't log out."));
      setConfirm(false);
      router.refresh();
    });

  return (
    <section aria-label="Sessions and devices" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2">
          Signed in on <strong className="font-semibold text-ink">{rows.length}</strong> {rows.length === 1 ? "device" : "devices"}.
        </p>
        <Button size="sm" variant="secondary" disabled={!others || pending} onClick={() => setConfirm(true)}>
          Log out of all other sessions
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-ink">{r.device}</span>
                {r.current ? <span className="rounded-sm bg-accent-soft px-1.5 py-px text-xs font-medium text-accent-text">This device</span> : null}
              </div>
              <p className="text-xs text-ink-3" suppressHydrationWarning>
                {KIND[r.kind]} · {r.ip ?? "Location unknown"} · Signed in {when(r.signedInAt)} · Last active {r.current ? "now" : timeAgo(new Date(r.lastActive))}
              </p>
            </div>
            {r.current ? null : (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => logOutSession(r.id))} aria-label={`Log out ${r.device}`}>
                Log out
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Log out of all other sessions?"
        description={`${others} other ${others === 1 ? "device" : "devices"} will be signed out on their next request. This device stays signed in.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={pending} onClick={() => run(logOutOtherSessions)}>
              Log out others
            </Button>
          </>
        }
      />
    </section>
  );
}

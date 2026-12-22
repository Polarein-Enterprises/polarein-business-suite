"use client";

/*
 * Settings ▸ Account ▸ Connected apps (7.5, decision 21 Dec 2026): one place where a person connects, sees and disconnects
 * the apps PBS can use as them. Google first, with one row per feature (Gmail, Calendar, Meet, Drive) and why it is off;
 * Microsoft and Webex are the per-person connections PBS already has. Logos, not names, with the name as tooltip and label.
 * Server: src/server/google/connection.ts, src/server/integration-actions.ts. Nothing here ever holds a token.
 */
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { ServiceLogo, type ServiceId } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { googleConnectUrl } from "@/lib/drive";
import { cx } from "@/components/ui/cx";
import type { GoogleStatus } from "@/server/google/connection";
import { disconnectGoogle, disconnectMicrosoft, disconnectWebex } from "@/server/integration-actions";
import { getConnectorState, listMcpGrants, type ConnectorState } from "@/server/mcp-grant-actions";
import { ConnectorPanel, type ConnectorPanelProps } from "./ConnectorPanel";

type Other = { id: "microsoft" | "webex"; label: string; email: string | null; state: "connected" | "needs_reconnect" | "disconnected"; ready: boolean };
export type ConnectedAppsProps = { google: GoogleStatus; googleReady: boolean; others: Other[]; connect: string | null };

const BACK = "/settings/connected-apps";
const FEATURE: Record<string, { logo: ServiceId; label: string; tip: string }> = {
  gmail: { logo: "gmail", label: "Gmail", tip: "Gmail: send meeting invitations from your own address" },
  calendar: { logo: "google_calendar", label: "Google Calendar", tip: "Google Calendar: your events beside your table dates" },
  meet: { logo: "google_meet", label: "Google Meet", tip: "Google Meet: create meeting links as you" },
  drive: { logo: "google_drive", label: "Google Drive", tip: "Google Drive: link and open your files" },
};
const NOTE: Record<string, string> = { google: "Google connected.", failed: "Google didn\u2019t connect. Try again.", "no-key": "Google isn\u2019t set up on the server yet." };

const Chip = ({ state }: { state: Other["state"] }) => (
  <span className={cx("inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-xs font-medium", state === "connected" ? "bg-active text-ink" : state === "needs_reconnect" ? "bg-danger-soft text-danger-ink" : "text-ink-3")}>
    <span aria-hidden className={cx("size-1.5 rounded-full", state === "connected" ? "bg-(--accent)" : state === "needs_reconnect" ? "bg-danger" : "bg-ink-4")} />
    {state === "connected" ? "Connected" : state === "needs_reconnect" ? "Needs reconnect" : "Disconnected"}
  </span>
);

/** Disconnect asks in one short line, in place, so the page doesn't jump. */
function Confirm({ what, onYes, busy }: { what: string; onYes: () => void; busy: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(true)}>
        Disconnect
      </Button>
    );
  return (
    <span role="group" aria-label={`Confirm disconnect ${what}`} className="inline-flex flex-wrap items-center gap-2 text-sm text-ink-2">
      Disconnect {what}?
      <Button className="max-[767px]:h-11" size="sm" variant="danger" disabled={busy} onClick={onYes} autoFocus>
        Disconnect
      </Button>
      <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}

/** 7.7 SN-12: the Claude connector below the apps: admins get the switches and address, everyone their own connections. */
function Connector() {
  const [p, setP] = useState<ConnectorPanelProps | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const st = await getConnectorState(); // admins only: members get ok false
      const g = await listMcpGrants(st.ok ? "all" : "mine");
      if (live && g.ok) setP({ isAdmin: st.ok, state: st.ok ? (st.state as ConnectorState) : undefined, grants: g.grants as ConnectorPanelProps["grants"] });
    })().catch(() => {});
    return () => void (live = false);
  }, []);
  return p ? <ConnectorPanel {...p} /> : null;
}

export function ConnectedApps({ google, googleReady, others, connect }: ConnectedAppsProps) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(connect ? (NOTE[connect] ?? null) : null);
  const go = (set: "connect" | "drive_view" | "drive_save") => (window.location.href = googleConnectUrl({ set, returnTo: BACK }));
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) =>
    start(async () => {
      const r = await fn();
      setNote(r.ok ? ok : (r.error ?? "Something went wrong."));
      router.refresh();
    });
  const caps = google.caps;
  const live = google.state === "connected";

  return (
    <section aria-labelledby="apps-h" className="flex max-w-3xl flex-col gap-4">
      <h2 id="apps-h" className="sr-only">
        Connected apps
      </h2>
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-ink-2">
        {note}
      </p>
      <div className="divide-y divide-line border-y border-line">
        {/* Google */}
        <div className="flex flex-col gap-3 py-4">
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2">
            <ServiceLogo id="google" size={24} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-medium text-ink">{google.email ?? "Google"}</span>
            </div>
            <Chip state={google.state} />
          </div>
          <ul className="flex flex-col" aria-label="What Google is used for">
            {google.features.map((f) => {
              const d = FEATURE[f.id];
              return (
                <li key={f.id} className="flex min-h-9 items-center gap-3">
                  <Tooltip content={d.tip}>
                    <span className="inline-flex size-6 items-center justify-center">
                      <ServiceLogo id={d.logo} size={20} />
                    </span>
                  </Tooltip>
                  <span className={cx("text-sm", f.on ? "text-ink-2" : "text-ink-3")}>{f.on ? "On" : `Off${f.reason ? ` · ${f.reason}` : ""}`}</span>
                </li>
              );
            })}
          </ul>
          <div className="flex min-h-9 flex-wrap items-center gap-2">
            {google.state === "disconnected" ? (
              googleReady ? (
                <Button className="max-[767px]:h-11" size="md" variant="primary" onClick={() => go("connect")}>
                  Connect Google
                </Button>
              ) : (
                <span className="text-sm text-ink-3">Ask an admin to set up Google in Keys &amp; connections.</span>
              )
            ) : null}
            {google.state === "needs_reconnect" ? (
              <>
                <Button className="max-[767px]:h-11" size="md" variant="primary" onClick={() => go("connect")}>
                  Reconnect Google
                </Button>
                <Button className="max-[767px]:h-11" size="md" variant="ghost" onClick={() => router.refresh()}>
                  Check again
                </Button>
              </>
            ) : null}
            {live && !caps?.driveRead ? (
              <Button className="max-[767px]:h-11" size="md" variant="secondary" onClick={() => go("drive_view")}>
                Allow viewing Drive
              </Button>
            ) : null}
            {live && !caps?.driveWrite ? (
              <Button className="max-[767px]:h-11" size="md" variant="secondary" onClick={() => go("drive_save")}>
                Allow saving to Drive
              </Button>
            ) : null}
            {google.state !== "disconnected" ? <Confirm what="Google" busy={pending} onYes={() => run(disconnectGoogle, "Google disconnected.")} /> : null}
          </div>
        </div>
        {/* Other per-person connections PBS already has */}
        {others.map((o) => (
          <div key={o.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 py-4">
            <ServiceLogo id={o.id} size={24} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{o.email ?? o.label}</span>
            <Chip state={o.state} />
            {o.state === "disconnected" || o.state === "needs_reconnect" ? (
              o.ready ? (
                <Button className="max-[767px]:h-11" size="md" variant={o.state === "needs_reconnect" ? "primary" : "secondary"} onClick={() => (window.location.href = `/api/connections/${o.id}?return=${BACK}`)}>
                  {o.state === "needs_reconnect" ? `Reconnect ${o.label}` : `Connect ${o.label}`}
                </Button>
              ) : (
                <span className="text-sm text-ink-3">Not set up</span>
              )
            ) : null}
            {o.state !== "disconnected" ? <Confirm what={o.label} busy={pending} onYes={() => run(o.id === "microsoft" ? disconnectMicrosoft : disconnectWebex, `${o.label} disconnected.`)} /> : null}
          </div>
        ))}
      </div>
      <Connector />
    </section>
  );
}

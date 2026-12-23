"use client";

/*
 * Settings ▸ Account ▸ Connected apps (7.5, decision 21 Dec 2026): one place where a person connects, sees and disconnects
 * the apps PBS can use as them. Google first, with one row per feature (Gmail, Calendar, Meet, Drive) and why it is off;
 * Microsoft and Webex are the per-person connections PBS already has. Logos, not names, with the name as tooltip and label.
 * Server: src/server/google/connection.ts, src/server/integration-actions.ts. Nothing here ever holds a token.
 */
import { useTranslations } from "next-intl";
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
const FEATURE: Record<string, { logo: ServiceId; label: string }> = {
  gmail: { logo: "gmail", label: "Gmail" },
  calendar: { logo: "google_calendar", label: "Google Calendar" },
  meet: { logo: "google_meet", label: "Google Meet" },
  drive: { logo: "google_drive", label: "Google Drive" },
};
const NOTES = ["google", "failed", "no-key"];

const Chip = ({ state }: { state: Other["state"] }) => {
  const t = useTranslations("settings.apps");
  return (
  <span className={cx("inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-xs font-medium", state === "connected" ? "bg-active text-ink" : state === "needs_reconnect" ? "bg-danger-soft text-danger-ink" : "text-ink-3")}>
    <span aria-hidden className={cx("size-1.5 rounded-full", state === "connected" ? "bg-(--accent)" : state === "needs_reconnect" ? "bg-danger" : "bg-ink-4")} />
    {state === "connected" ? t("connected") : state === "needs_reconnect" ? t("needsReconnect") : t("disconnected")}
  </span>
  );
};

/** Disconnect asks in one short line, in place, so the page doesn't jump. */
function Confirm({ what, onYes, busy }: { what: string; onYes: () => void; busy: boolean }) {
  const t = useTranslations("settings.apps");
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(true)}>
        {t("disconnect")}
      </Button>
    );
  return (
    <span role="group" aria-label={t("confirmDisconnect", { what })} className="inline-flex flex-wrap items-center gap-2 text-sm text-ink-2">
      {t("disconnectWhat", { what })}
      <Button className="max-[767px]:h-11" size="sm" variant="danger" disabled={busy} onClick={onYes} autoFocus>
        {t("disconnect")}
      </Button>
      <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(false)}>
        {t("cancel")}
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
  const t = useTranslations("settings.apps");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(connect && NOTES.includes(connect) ? t(`note.${connect}`) : null);
  const go = (set: "connect" | "drive_view" | "drive_save") => (window.location.href = googleConnectUrl({ set, returnTo: BACK }));
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) =>
    start(async () => {
      const r = await fn();
      setNote(r.ok ? ok : (r.error ?? t("somethingWentWrong")));
      router.refresh();
    });
  const caps = google.caps;
  const live = google.state === "connected";

  return (
    <section aria-labelledby="apps-h" className="flex max-w-3xl flex-col gap-6">
      <h2 id="apps-h" className="sr-only">
        {t("connectedApps")}
      </h2>
      {/* Always in the page so a screen reader hears the note; it takes no room while it is empty. */}
      <p role="status" aria-live="polite" className={note ? "text-sm text-ink-2" : "sr-only"}>
        {note}
      </p>
      {/* Google: one card. Who is connected, the four services in one even row (2 x 2 on phones), then what can be done. */}
      <div className="overflow-hidden rounded-md border border-line">
        <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
          <ServiceLogo id="google" size={28} />
          <span className="min-w-0 flex-1 truncate text-md font-medium text-ink">{google.email ?? "Google"}</span>
          <Chip state={google.state} />
        </div>
        <ul className="grid grid-cols-2 gap-px border-y border-line bg-line sm:grid-cols-4" aria-label={t("whatGoogleIsUsed")}>
          {google.features.map((f) => {
            const d = FEATURE[f.id];
            return (
              <li key={f.id} className="flex min-h-14 min-w-0 items-center gap-3 bg-canvas px-4 py-3">
                <Tooltip content={t(`tip.${f.id}`)}>
                  <span tabIndex={0} className={cx("inline-flex size-7 shrink-0 items-center justify-center rounded-sm", !f.on && "opacity-45 grayscale")}>
                    <ServiceLogo id={d.logo} size={24} />
                  </span>
                </Tooltip>
                <span className="flex min-w-0 flex-col">
                  <span className={cx("inline-flex items-center gap-1.5 text-sm font-medium", f.on ? "text-ink" : "text-ink-3")}>
                    <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", f.on ? "bg-success" : "border border-ink-4")} />
                    {f.on ? t("on") : t("off", { detail: "" })}
                  </span>
                  {!f.on && f.reason ? <span className="text-xs text-ink-3">{f.reason}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="flex min-h-14 flex-wrap items-center gap-2 px-4 py-3">
          {google.state === "disconnected" ? (
            googleReady ? (
              <Button className="max-[767px]:h-11" size="md" variant="primary" onClick={() => go("connect")}>
                {t("connectGoogle")}
              </Button>
            ) : (
              <span className="text-sm text-ink-3">{t("askAnAdminTo")}</span>
            )
          ) : null}
          {google.state === "needs_reconnect" ? (
            <>
              <Button className="max-[767px]:h-11" size="md" variant="primary" onClick={() => go("connect")}>
                {t("reconnectGoogle")}
              </Button>
              <Button className="max-[767px]:h-11" size="md" variant="ghost" onClick={() => router.refresh()}>
                {t("checkAgain")}
              </Button>
            </>
          ) : null}
          {live && !caps?.driveRead ? (
            <Button className="max-[767px]:h-11" size="md" variant="secondary" onClick={() => go("drive_view")}>
              {t("allowViewingDrive")}
            </Button>
          ) : null}
          {live && !caps?.driveWrite ? (
            <Button className="max-[767px]:h-11" size="md" variant="secondary" onClick={() => go("drive_save")}>
              {t("allowSavingToDrive")}
            </Button>
          ) : null}
          {google.state !== "disconnected" ? (
            <span className="ml-auto inline-flex">
              <Confirm what="Google" busy={pending} onYes={() => run(disconnectGoogle, t("googleDisconnected"))} />
            </span>
          ) : null}
        </div>
      </div>
      {/* Other per-person connections PBS already has */}
      {others.map((o) => (
        <div key={o.id} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-line px-4 py-3">
          <ServiceLogo id={o.id} size={28} />
          <span className="min-w-0 flex-1 truncate text-md font-medium text-ink">{o.email ?? o.label}</span>
          <Chip state={o.state} />
          {o.state === "disconnected" || o.state === "needs_reconnect" ? (
            o.ready ? (
              <Button className="max-[767px]:h-11" size="md" variant={o.state === "needs_reconnect" ? "primary" : "secondary"} onClick={() => (window.location.href = `/api/connections/${o.id}?return=${BACK}`)}>
                {o.state === "needs_reconnect" ? t("reconnectLabel", { label: o.label }) : t("connectLabel", { label: o.label })}
              </Button>
            ) : (
              <span className="text-sm text-ink-3">{t("notSetUp")}</span>
            )
          ) : null}
          {o.state !== "disconnected" ? <Confirm what={o.label} busy={pending} onYes={() => run(o.id === "microsoft" ? disconnectMicrosoft : disconnectWebex, t("disconnectedNotice", { label: o.label }))} /> : null}
        </div>
      ))}
      <Connector />
    </section>
  );
}

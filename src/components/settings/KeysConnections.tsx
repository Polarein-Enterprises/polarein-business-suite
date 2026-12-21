"use client";

/*
 * Settings ▸ Organisation ▸ Keys & connections (7.3 phase B). One hairline-divided list: AI, video platforms,
 * the rest. Secrets are write-only: the server sends "set" and the last 4 characters, never the value. Server:
 * src/server/integration-actions.ts, lookup src/server/integrations.ts.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { maskedHint, PLATFORM_IDS, PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { disconnectGoogle, disconnectMicrosoft, disconnectWebex, removeKeys, saveKeys, setProviderEnabled, testKeys } from "@/server/integration-actions";
import type { IntegrationView } from "@/server/integrations";
import { updateMeetingSettings } from "@/server/meeting-actions";
import type { GoogleHealth } from "@/server/google/connection";

export type KeysProps = {
  initial: IntegrationView[];
  email: { mode: "off" | "smtp" | "log" };
  storageDir: string;
  redirectUri: string;
  google: { email: string | null; status: string } | null;
  microsoft: { email: string | null; status: string } | null;
  microsoftRedirectUri: string;
  webex: { email: string | null; status: string } | null;
  webexRedirectUri: string;
  defaultPlatform: PlatformId;
  connect: string | null;
  health: GoogleHealth;
};

const GROUPS: [IntegrationView["group"], string][] = [
  ["ai", "AI"],
  ["video", "Meeting providers"],
  ["other", "Other"],
];
const STATE: Record<IntegrationView["state"], string> = { empty: "Not set up", saved: "Saved", env: "Environment variable", unreadable: "Enter again" };

export function KeysConnections({ initial, email, storageDir, redirectUri, google, microsoft, microsoftRedirectUri, webex, webexRedirectUri, defaultPlatform, connect, health }: KeysProps) {
  const router = useRouter();
  const [views, setViews] = useState(initial);
  const [platform, setPlatform] = useState(defaultPlatform);
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(connect === "google" ? "Google connected." : connect === "failed" ? "Google didn't connect. Try again." : connect === "no-key" ? "Google isn\u2019t set up on the server yet." : connect === "microsoft" ? "Microsoft connected." : connect === "failed-microsoft" ? "Microsoft didn't connect. Try again." : connect === "no-key-microsoft" ? "Add the Microsoft app details first." : connect === "webex" ? "Webex connected." : connect === "failed-webex" ? "Webex didn't connect. Try again." : connect === "no-key-webex" ? "Add the Webex integration first." : null);
  const savePlatform = (p: PlatformId) => {
    setPlatform(p);
    start(async () => {
      const r = await updateMeetingSettings({ defaultPlatform: p });
      setNote(r.ok ? "Default saved." : r.error);
    });
  };
  return (
    <section aria-labelledby="keys-h" className="flex max-w-3xl flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h2 id="keys-h" className="text-md font-semibold text-ink">
          Keys &amp; connections
        </h2>
        <p className="text-sm text-ink-3">Everything PBS needs from outside services. Fields start empty; nothing is created until a key is added. Saved values are encrypted and can&rsquo;t be read back here. An environment variable is used when nothing is saved.</p>
        {note ? (
          <p role="status" className="text-sm text-ink-2">
            {note}
          </p>
        ) : null}
      </div>

      {GROUPS.map(([g, title]) => (
        <div key={g} className="flex flex-col">
          <h3 className="pb-2 text-xs font-medium tracking-wide text-ink-3 uppercase">{title}</h3>
          <div className="divide-y divide-line border-y border-line">
            {views
              .filter((v) => v.group === g)
              .map((v) => (
                <Provider key={v.id} health={health} v={v} onViews={setViews} redirectUri={redirectUri} google={google} microsoft={microsoft} microsoftRedirectUri={microsoftRedirectUri} webex={webex} webexRedirectUri={webexRedirectUri} onDone={() => router.refresh()} />
              ))}
            {g === "video" ? (
              <div className="flex flex-col gap-2 py-4">
                <span id="default-platform-l" className="text-sm font-medium text-ink">
                  Default video platform
                </span>
                <div id="default-platform" role="radiogroup" aria-labelledby="default-platform-l" className="flex flex-wrap gap-1.5">
                  {PLATFORM_IDS.filter((p) => views.find((v) => v.id === (p === "google_meet" ? "google" : p === "teams" ? "microsoft" : p))?.enabled !== false).map((p) => (
                    <Tooltip key={p} content={PLATFORM_LABEL[p]}>
                      <button type="button" role="radio" aria-checked={platform === p} aria-label={PLATFORM_LABEL[p]} disabled={pending} onClick={() => savePlatform(p)} className={cx("inline-flex h-8 min-w-9 items-center justify-center rounded-sm border px-2.5 disabled:opacity-50", platform === p ? "border-(--accent-mark) bg-hover" : "border-line-input hover:bg-hover")}>
                        <ServiceLogo id={SERVICE_FOR[p]} size={20} decorative />
                      </button>
                    </Tooltip>
                  ))}
                </div>
                <p className="text-sm text-ink-3">What Start and Schedule use until a person picks another. Each person&rsquo;s own choice is kept on their account. Only providers that are switched on are offered.</p>
              </div>
            ) : null}
            {g === "other" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-4">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium text-ink">Email</span>
                    <span className="text-sm text-ink-3">Invitations by email are opt-in. {email.mode === "off" ? "Not set up." : email.mode === "smtp" ? "SMTP is set up." : "Log only (development)."}</span>
                  </div>
                  <Link href="/settings/organisation/email" className="text-sm font-medium text-accent-text underline-offset-4 hover:underline">
                    Open Email settings
                  </Link>
                </div>
                <div className="flex flex-col gap-0.5 py-4">
                  <span className="text-sm font-medium text-ink">Recording storage</span>
                  <span className="text-sm text-ink-3">
                    Audio is stored on this server&rsquo;s disk at <code className="rounded-xs bg-hover px-1 text-xs">{storageDir}</code>. Change it with MEETINGS_DATA_DIR in .env.
                  </span>
                </div>
              </>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}

function Provider({ health, v, onViews, redirectUri, google, microsoft, microsoftRedirectUri, webex, webexRedirectUri, onDone }: { health: GoogleHealth; v: IntegrationView; onViews: (v: IntegrationView[]) => void; redirectUri: string; google: KeysProps["google"]; microsoft: KeysProps["microsoft"]; microsoftRedirectUri: string; webex: KeysProps["webex"]; webexRedirectUri: string; onDone: () => void }) {
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(v.fields.filter((f) => !f.secret).map((f) => [f.key, f.value])));
  const [replacing, setReplacing] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, start] = useTransition();
  const set = (k: string, x: string) => setVals((s) => ({ ...s, [k]: x }));
  const envOnly = v.id === "google" || v.id === "zoom"; // keys live in the server's environment; only a status shows here
  const anySaved = !envOnly && (v.state === "saved" || v.state === "unreadable");
  const run = (f: () => Promise<{ ok: true; data: IntegrationView[] | { result: { ok: boolean; message: string }; views: IntegrationView[] } } | { ok: false; error: string }>, done: string) =>
    start(async () => {
      setStatus(null);
      const r = await f();
      if (!r.ok) return setStatus({ text: r.error, error: true });
      const views = Array.isArray(r.data) ? r.data : r.data.views;
      onViews(views);
      const nv = views.find((x) => x.id === v.id);
      if (nv) setVals(Object.fromEntries(nv.fields.filter((x) => !x.secret).map((x) => [x.key, x.value])));
      setReplacing({});
      setStatus(Array.isArray(r.data) ? { text: done } : { text: r.data.result.message, error: !r.data.result.ok });
      onDone();
    });
  const save = () => {
    const body: Record<string, string> = {};
    for (const f of v.fields) {
      const x = (vals[f.key] ?? "").trim();
      if (x) body[f.key] = x;
    }
    run(() => saveKeys(v.id, body), "Saved");
  };
  const secretInputs = v.fields.filter((f) => f.secret);
  const hasNewSecret = secretInputs.some((f) => (vals[f.key] ?? "").trim());
  const hasNewPublic = v.fields.some((f) => !f.secret && (vals[f.key] ?? "") !== f.value);
  return (
    <div className="flex flex-col gap-3 py-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-ink">
          {v.id === "google" ? (
            <>
              <ServiceLogo id="google_meet" size={20} />
              <ServiceLogo id="google_calendar" size={20} />
            </>
          ) : SERVICE_FOR[v.id] ? (
            <ServiceLogo id={SERVICE_FOR[v.id]} size={20} />
          ) : null}
          {v.label}
        </h4>
        <span className={cx("text-xs", v.state === "empty" ? "text-ink-3" : v.state === "unreadable" ? "text-danger-ink" : "text-ink-2")}>
          {envOnly ? (v.state === "empty" ? "Not set up on the server" : "Set up on the server") : STATE[v.state]}
          {v.lastTestedAt ? (v.lastTestOk ? " · test passed" : " · test failed") : ""}
        </span>
        {v.group === "video" ? (
          <label className="ml-auto flex items-center gap-1.5 text-xs text-ink-2">
            <input type="checkbox" className="size-3.5 accent-(--accent)" checked={v.enabled} disabled={pending} onChange={(e) => run(() => setProviderEnabled(v.id, e.target.checked), e.target.checked ? "Switched on" : "Switched off")} />
            {v.enabled ? "On" : "Off"}
          </label>
        ) : null}
      </div>
      <p className="text-sm text-ink-3">
        {v.blurb} <span className="whitespace-nowrap">Used for: {v.usedBy}.</span>
      </p>
      {v.state === "unreadable" ? <p className="text-sm text-danger-ink">The saved value can&rsquo;t be read because APP_SECRET changed. Enter it again.</p> : null}
      <div className="grid gap-3 min-[640px]:grid-cols-2">
        {v.fields.map((f) => {
          const id = `k-${v.id}-${f.key}`;
          const showMask = f.secret && f.set && !replacing[f.key] && !(vals[f.key] ?? "");
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={id} className="text-sm font-medium text-ink-2">
                {f.label}
              </label>
              {showMask ? (
                <div className="flex items-center gap-2">
                  <span id={id} className="num flex h-8 min-w-0 flex-1 items-center rounded-sm border border-line bg-hover px-2.5 text-sm text-ink-2">
                    {maskedHint(f.hint)}
                  </span>
                  <Button size="sm" variant="secondary" onClick={() => setReplacing((s) => ({ ...s, [f.key]: true }))}>
                    Replace
                  </Button>
                </div>
              ) : (
                <Input id={id} type={f.secret ? "password" : "text"} value={vals[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder ?? ""} autoComplete="off" spellCheck={false} data-1p-ignore />
              )}
              {f.env && v.state === "env" && f.set ? <p className="text-xs text-ink-3">Using environment variable {f.env}.</p> : f.env ? <p className="text-xs text-ink-3">Falls back to {f.env}.</p> : null}
            </div>
          );
        })}
      </div>
      {v.id === "google" ? (
        <div className="flex flex-col gap-2 text-sm text-ink-3">
          <p>
            Redirect address to register in Google Cloud Console: <code className="rounded-xs bg-hover px-1 text-xs break-all">{redirectUri}</code>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {google?.status === "connected" ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-ink-2"><ServiceLogo id="google" size={16} decorative />Your account{google.email ? `: ${google.email}` : ""} is connected.</span>
                <Button size="sm" variant="secondary" onClick={() => start(async () => void (await disconnectGoogle(), onDone()))}>
                  Disconnect
                </Button>
              </>
            ) : v.state === "saved" || v.state === "env" ? (
              <Button size="sm" variant="secondary" onClick={() => (window.location.href = "/api/connections/google?return=/settings/organisation/keys")}>
                Connect my Google account
              </Button>
            ) : (
              <span>Not set up on the server yet.</span>
            )}
          </div>
          {health.connected + health.needsReconnect > 0 ? (
            <p role="status" className="text-sm text-ink-3">
              {health.connected} connected
              {health.driveViewOnly ? ` · ${health.driveViewOnly} view-only Drive` : ""}
              {health.needsReconnect ? ` · ${health.needsReconnect} need${health.needsReconnect === 1 ? "s" : ""} to reconnect: ${health.needReconnectNames.join(", ")}` : ""}
              {health.clientIdTail ? ` · client …${health.clientIdTail}` : ""}
            </p>
          ) : null}
        </div>
      ) : null}
      {v.id === "microsoft" ? (
        <div className="flex flex-col gap-2 text-sm text-ink-3">
          <p>
            To let each person create Teams meetings as themselves, add this redirect address to the app (Authentication, Web) and the delegated permission OnlineMeetings.ReadWrite:{" "}
            <code className="rounded-xs bg-hover px-1 text-xs break-all">{microsoftRedirectUri}</code>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {microsoft?.status === "connected" ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-ink-2"><ServiceLogo id="microsoft" size={16} decorative />Your account{microsoft.email ? `: ${microsoft.email}` : ""} is connected.</span>
                <Button size="sm" variant="secondary" onClick={() => start(async () => void (await disconnectMicrosoft(), onDone()))}>
                  Disconnect
                </Button>
              </>
            ) : v.state === "saved" || v.state === "env" ? (
              <Button size="sm" variant="secondary" onClick={() => (window.location.href = "/api/connections/microsoft?return=/settings/organisation/keys")}>
                Connect my Microsoft account
              </Button>
            ) : (
              <span>Save the tenant ID, client ID and secret to connect your Microsoft account. Without it Teams meetings use the organisation&rsquo;s app.</span>
            )}
          </div>
        </div>
      ) : null}
      {v.id === "zoom" ? <p className="text-sm text-ink-3">One organisation app, no per-person sign-in. Meetings are created for the Zoom user whose email matches the person&rsquo;s PBS email.</p> : null}
      {v.id === "webex" ? (
        <div className="flex flex-col gap-2 text-sm text-ink-3">
          <p>
            Redirect address to register in the Webex integration: <code className="rounded-xs bg-hover px-1 text-xs break-all">{webexRedirectUri}</code>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {webex?.status === "connected" ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-ink-2"><ServiceLogo id="webex" size={16} decorative />Your account{webex.email ? `: ${webex.email}` : ""} is connected.</span>
                <Button size="sm" variant="secondary" onClick={() => start(async () => void (await disconnectWebex(), onDone()))}>
                  Disconnect
                </Button>
              </>
            ) : v.state === "saved" || v.state === "env" ? (
              <Button size="sm" variant="secondary" onClick={() => (window.location.href = "/api/connections/webex?return=/settings/organisation/keys")}>
                Connect my Webex account
              </Button>
            ) : (
              <span>Save the client ID and secret to connect your Webex account.</span>
            )}
          </div>
        </div>
      ) : null}
      {v.id === "other" ? <p className="text-sm text-ink-3">Always available. Nothing to set up.</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {v.fields.length ? (
        <Button size="sm" variant="primary" onClick={save} disabled={pending || !(hasNewSecret || hasNewPublic)}>
          Save
        </Button>
        ) : null}
        {v.testable ? (
          <Button size="sm" variant="secondary" onClick={() => run(() => testKeys(v.id), "")} disabled={pending || (v.state === "empty" && v.id !== "jitsi")} title={v.state === "empty" && v.id !== "jitsi" ? "Add a key first" : undefined}>
            Test connection
          </Button>
        ) : null}
        {anySaved ? (
          <Button size="sm" variant="ghost" onClick={() => run(() => removeKeys(v.id), "Removed")} disabled={pending}>
            Remove
          </Button>
        ) : null}
        <p role="status" aria-live="polite" className={cx("text-sm", status?.error ? "text-danger-ink" : "text-ink-3")}>
          {status?.text ?? (v.lastTestError && !v.lastTestOk ? v.lastTestError : "")}
        </p>
      </div>
    </div>
  );
}

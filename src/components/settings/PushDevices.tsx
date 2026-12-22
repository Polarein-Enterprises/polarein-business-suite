"use client";

/*
 * 7.7 SN-6: this person's browsers and phones that get push alerts. "Turn on" registers the service worker (/sw.js), subscribes with the
 * server's public key and saves the subscription. Push needs HTTPS (or localhost) and the server's VAPID keys: without them the panel says so.
 * Server: src/server/push-actions.ts.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { parseUserAgent } from "@/lib/user-agent";
import { getPushConfig, listPushDevices, registerPushDevice, removePushDevice, renamePushDevice, testPushDevice } from "@/server/push-actions";

type Device = Awaited<ReturnType<typeof listPushDevices>>[number];
const msg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
const when = (d: Date | string | null) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Never");
const key = (b64u: string) => {
  const raw = atob(b64u.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64u.length / 4) * 4, "="));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export function PushDevices() {
  const [cfg, setCfg] = useState<{ configured: boolean; publicKey: string | null } | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [pending, start] = useTransition();
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  const load = useCallback(async () => setDevices(await listPushDevices()), []);
  useEffect(() => {
    getPushConfig().then(setCfg, () => setCfg({ configured: false, publicKey: null }));
    load().catch(() => {});
  }, [load]);

  const run = (fn: () => Promise<string | void>) =>
    start(async () => {
      try {
        setNote((await fn()) ?? null);
        await load();
      } catch (e) {
        setNote(msg(e));
      }
    });

  const turnOn = () =>
    run(async () => {
      if (!cfg?.publicKey) throw new Error("Push isn't set up on this server.");
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked in this browser.");
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(cfg.publicKey) }));
      const j = sub.toJSON();
      if (!j.endpoint || !j.keys?.p256dh || !j.keys.auth) throw new Error("This browser didn't give a usable push address.");
      const d = parseUserAgent(navigator.userAgent);
      await registerPushDevice({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, label: `${d.browser} on ${d.os}` });
      return "Push is on for this browser.";
    });

  return (
    <section aria-labelledby="push-h" className="flex flex-col gap-3">
      <div className="flex min-h-11 flex-wrap items-center gap-3">
        <h3 id="push-h" className="text-sm font-semibold text-ink">
          Push devices
        </h3>
        {cfg?.configured && supported ? (
          <Button size="sm" variant="secondary" className="ml-auto max-sm:h-11" disabled={pending} onClick={turnOn}>
            Turn on for this browser
          </Button>
        ) : null}
      </div>
      {cfg && !cfg.configured ? <p className="text-sm text-ink-3">Push isn&rsquo;t set up on this server.</p> : null}
      {cfg?.configured && !supported ? <p className="text-sm text-ink-3">This browser can&rsquo;t receive push.</p> : null}
      <p role="status" aria-live="polite" className={cx("min-h-5 text-sm text-ink-2", !note && "sr-only")}>
        {note}
      </p>
      {devices.length ? (
        <ul className="divide-y divide-line border-y border-line">
          {devices.map((d) => (
            <li key={d.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 py-2">
              {editing?.id === d.id ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const label = editing.label.trim();
                    if (!label) return setEditing(null);
                    run(async () => void (await renamePushDevice(d.id, label)));
                    setEditing(null);
                  }}
                >
                  <Input value={editing.label} maxLength={60} autoFocus aria-label="Device name" onChange={(e) => setEditing({ id: d.id, label: e.target.value })} onKeyDown={(e) => e.key === "Escape" && setEditing(null)} className="h-8 max-sm:h-11" />
                  <Button size="sm" type="submit" variant="secondary" className="max-sm:h-11">
                    Save
                  </Button>
                </form>
              ) : (
                <button type="button" className="min-w-0 flex-1 truncate text-left text-sm font-medium text-ink hover:underline max-sm:min-h-11" title="Rename" onClick={() => setEditing({ id: d.id, label: d.label ?? "" })}>
                  {d.label ?? "Unnamed device"}
                  <span className="ml-2 text-xs font-normal text-ink-3">Last sent {when(d.lastSuccessAt)}</span>
                </button>
              )}
              {d.needsAttention ? <span className="inline-flex h-5 items-center rounded-full bg-danger-soft px-2 text-xs font-medium text-danger-ink">Needs attention</span> : null}
              <Button size="sm" variant="ghost" className="max-sm:h-11" disabled={pending} onClick={() => run(async () => ((await testPushDevice(d.id)).ok ? "Test sent." : "The test didn't arrive. Try again or remove this device."))}>
                Test
              </Button>
              <Button size="sm" variant="ghost" className="max-sm:h-11" disabled={pending} onClick={() => run(() => removePushDevice(d.id))}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

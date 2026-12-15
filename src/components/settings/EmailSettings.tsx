"use client";

/*
 * Settings ▸ Workspace ▸ Email: how PBS sends email (Not set up / SMTP / Log only), a test email, and Sent mail
 * (the outbox). Teamspace owners can change it; everyone else sees it read-only. Server: src/server/send-actions.ts.
 * The SMTP password never comes back from the server: the form only knows whether one is saved.
 */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { saveEmailSettings, sendTestEmail, type EmailSettings as Settings } from "@/server/send-actions";

type OutboxRow = { id: string; to: string; subject: string; status: string; error: string | null; itemRef: string | null; pageId: string | null; createdAt: string; sender: string | null; html: string };

const MODES = [
  ["off", "Not set up", "PBS sends no email. Send still reaches people in PBS through their Inbox, and “Open in my mail app” works for anyone."],
  ["smtp", "SMTP", "Send through your mail server (Google Workspace, Microsoft 365, or any SMTP service)."],
  ["log", "Log only (development)", "Nothing leaves the server: each email is written to Sent mail below, where you can read it."],
] as const;

export function EmailSettings({ initial, outbox }: { initial: Settings; outbox: OutboxRow[] }) {
  const router = useRouter();
  const ro = !initial.canManage;
  const [mode, setMode] = useState(initial.mode);
  const [smtp, setSmtp] = useState({ ...initial.smtp, password: "", clearPassword: false });
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof typeof smtp>(k: K, v: (typeof smtp)[K]) => setSmtp((s) => ({ ...s, [k]: v }));
  const run = (f: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, done: string) =>
    start(async () => {
      setStatus(null);
      const r = await f();
      setStatus(r.ok ? { text: done } : { text: r.error, error: true });
      if (r.ok) {
        setSmtp((s) => ({ ...s, password: "", clearPassword: false }));
        router.refresh();
      }
    });
  const save = () => run(() => saveEmailSettings({ mode, smtp: { ...smtp, port: Number(smtp.port) } }), "Saved");
  const field = (id: keyof typeof smtp, label: string, input: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`email-${id}`} className="text-sm font-medium text-ink-2">
        {label}
      </label>
      {input}
      {hint ? <p className="text-xs text-ink-3">{hint}</p> : null}
    </div>
  );

  return (
    <section id="workspace" aria-labelledby="settings-workspace" className="flex max-w-[calc(180px+42rem)] flex-col gap-8 border-t border-line pt-6 min-[900px]:pl-[180px]">
      <div className="flex flex-col gap-0.5">
        <h2 id="settings-workspace" className="text-md font-semibold text-ink">
          Workspace
        </h2>
        <p className="text-sm text-ink-3">Settings for everyone in the workspace. {ro ? "Only organisation owners and admins can change them." : "You can change them because you’re an organisation owner or admin."}</p>
      </div>

      <div id="email" className="flex scroll-mt-10 flex-col gap-4">
        <h3 className="text-base font-semibold text-ink">Email</h3>
        <fieldset disabled={ro || pending} className="flex flex-col gap-1">
          <legend className="pb-1.5 text-xs font-medium text-ink-3">Delivery</legend>
          {MODES.map(([v, label, hint]) => (
            <label key={v} className="-mx-2 flex cursor-pointer items-start gap-2.5 rounded-sm px-2 py-1.5 transition-colors hover:bg-hover has-checked:bg-active">
              <input type="radio" name="email-mode" value={v} checked={mode === v} onChange={() => setMode(v)} className="mt-0.5 size-4 shrink-0 accent-accent" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium text-ink">{label}</span>
                <span className="text-sm text-ink-3">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {mode === "smtp" ? (
          <fieldset disabled={ro || pending} className="grid gap-3 min-[640px]:grid-cols-2">
            <legend className="pb-1.5 text-xs font-medium text-ink-3">SMTP server</legend>
            {field("host", "Host", <Input id="email-host" value={smtp.host} onChange={(e) => set("host", e.target.value)} placeholder="smtp.example.com" spellCheck={false} />)}
            <div className="grid grid-cols-[96px_1fr] gap-3">
              {field("port", "Port", <Input id="email-port" type="number" min={1} max={65535} value={smtp.port} onChange={(e) => set("port", Number(e.target.value))} className="num" />)}
              {field(
                "secure",
                "Encryption",
                <select id="email-secure" value={smtp.secure ? "tls" : "starttls"} onChange={(e) => set("secure", e.target.value === "tls")} className={cx(fieldClass, "border-line-input h-11 px-2 text-base min-[768px]:h-8")}>
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="tls">TLS (465)</option>
                </select>,
              )}
            </div>
            {field("user", "Username", <Input id="email-user" value={smtp.user} onChange={(e) => set("user", e.target.value)} autoComplete="off" spellCheck={false} />)}
            {field(
              "password",
              "Password",
              <Input
                id="email-password"
                type="password"
                value={smtp.password}
                onChange={(e) => set("password", e.target.value)}
                placeholder={initial.smtp.passwordSaved && !smtp.clearPassword ? "••••• saved" : ""}
                autoComplete="new-password"
              />,
              initial.appSecretSet ? "Encrypted with APP_SECRET (AES-256-GCM). Leave empty to keep the saved one." : "Set APP_SECRET in .env before saving a password.",
            )}
            {field("fromName", "From name", <Input id="email-fromName" value={smtp.fromName} onChange={(e) => set("fromName", e.target.value)} placeholder="PBS" />)}
            {field("fromAddress", "From address", <Input id="email-fromAddress" type="email" value={smtp.fromAddress} onChange={(e) => set("fromAddress", e.target.value)} placeholder="pbs@example.com" spellCheck={false} />, "Replies go to the person who sent it.")}
            {initial.smtp.passwordSaved ? (
              <label className="flex items-center gap-2 text-sm text-ink-2 min-[640px]:col-span-2">
                <input type="checkbox" checked={smtp.clearPassword} onChange={(e) => set("clearPassword", e.target.checked)} className="size-4 accent-accent" />
                Remove the saved password
              </label>
            ) : null}
          </fieldset>
        ) : null}

        {ro ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={save} disabled={pending}>
              Save
            </Button>
            <Button variant="secondary" onClick={() => run(sendTestEmail, `Test email ${initial.mode === "log" ? "logged" : "sent"} to ${initial.myEmail}`)} disabled={pending || initial.mode === "off"} title={initial.mode === "off" ? "Save a delivery setup first" : undefined}>
              Send test email
            </Button>
            <p role="status" aria-live="polite" className={cx("text-sm", status?.error ? "text-danger-ink" : "text-ink-3")}>
              {status?.text}
            </p>
          </div>
        )}
        <p className="text-sm text-ink-3">Limits: 20 recipients per send, 30 emails per person per hour.</p>
      </div>

      <SentMail rows={outbox} />
    </section>
  );
}

function SentMail({ rows }: { rows: OutboxRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div id="sent-mail" className="flex scroll-mt-10 flex-col gap-2">
      <h3 className="text-base font-semibold text-ink">
        Sent mail <span className="num text-sm font-normal text-ink-3">{rows.length}</span>
      </h3>
      {rows.length ? (
        <ul className="flex flex-col border-t border-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-col border-b border-line-faint py-0.5">
              <button
                type="button"
                aria-expanded={open === r.id}
                onClick={() => setOpen(open === r.id ? null : r.id)}
                className="-mx-2 flex h-(--row-list) items-center gap-3 rounded-sm px-2 text-left transition-colors hover:bg-hover aria-expanded:bg-active min-[768px]:h-9"
              >
                <span className={cx("w-14 shrink-0 text-xs font-medium", r.status === "failed" ? "text-danger-ink" : "text-ink-3")}>{r.status === "sent" ? "Sent" : r.status === "logged" ? "Logged" : "Failed"}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink">{r.subject}</span>
                <span className="max-w-56 truncate text-sm text-ink-2 max-[639px]:hidden">{r.to}</span>
                <span className="num shrink-0 text-sm text-ink-3" suppressHydrationWarning>
                  {new Date(r.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                </span>
              </button>
              {open === r.id ? (
                <div className="flex flex-col gap-2 pt-1 pb-3 min-[640px]:pl-[68px]">
                  <p className="text-sm text-ink-3">
                    From {r.sender ?? "someone"} · {r.itemRef ?? ""}
                    {r.error ? <span className="block text-danger-ink">{r.error}</span> : null}
                  </p>
                  {/* The stored email, sandboxed: no scripts, no same-origin access. */}
                  <iframe title={`Email: ${r.subject}`} sandbox="" srcDoc={r.html} className="h-96 w-full rounded-md border border-line bg-white" />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">No email yet. Every email PBS sends or logs shows up here with its status.</p>
      )}
    </div>
  );
}

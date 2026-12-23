"use client";

/*
 * Settings ▸ Organisation ▸ Connectors (7.9 AU-5 to AU-11): each service with its status, and the webhooks. One button per
 * action, per row. A secret, token or address is shown once, in the dialog that follows the save that made it.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate, formatRelative } from "@/lib/format";
import { connectorLog, disconnectConnector, type ConnectorView, type PickerTable } from "@/server/connector-actions";
import type { githubSettings } from "@/server/github-actions";
import { rotateTallyToken, type tallySettings } from "@/server/tally-actions";
import { deleteWebhook, rotateWebhookSecret, sendTestWebhook, setWebhookPaused, webhookDeliveries, webhookLog } from "@/server/webhook-actions";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Dialog } from "@/components/ui/Dialog";
import { InfoTip } from "@/components/ui/InfoTip";
import { ServiceLogo, type ServiceId } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { GithubDialog, PhoneDialog, TallyDialog, WhatsappDialog } from "./SetupDialogs";
import { ConfirmDialog, Problem, ShownOnce, touch, useRun, type Confirm, type Once } from "./shared";
import { WebhookDialog, type Webhook } from "./WebhookDialog";

const LOGO: Partial<Record<ConnectorView["key"], ServiceId>> = { slack: "slack", github: "github", whatsapp: "whatsapp" };
type Entry = { id: string; at: Date; status: string; text: string };
type Open =
  | { kind: "setup"; key: ConnectorView["key"] }
  | { kind: "webhook"; edit?: Webhook }
  | { kind: "log"; title: string; load: () => Promise<Entry[]> };

type Props = {
  owner: boolean;
  connectors: ConnectorView[];
  webhooks: Webhook[];
  github: Awaited<ReturnType<typeof githubSettings>>;
  tally: Awaited<ReturnType<typeof tallySettings>>;
  tables: PickerTable[];
  connect?: string;
};

const chip = (bad: boolean) => cx("rounded-sm bg-hover px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", bad ? "text-danger-ink" : "text-ink-2");
const rowClass = "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-faint py-3";

/** An address cut in the middle, so its end and the status after it stay readable; all of it on hover or tap. */
function Address({ url }: { url: string }) {
  const [open, setOpen] = useState(false);
  // Without the scheme, so what is left of a cut address starts with whose it is.
  const short = url.replace(/^https:\/\//, "");
  return (
    <Tooltip content={<span className="break-all">{url}</span>} open={open} onOpenChange={setOpen} className="pbs-tip-tap">
      <span
        tabIndex={0}
        aria-label={url}
        className="flex min-w-0"
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
      >
        <span className="truncate">{short.slice(0, -12)}</span>
        <span className="shrink-0">{short.slice(-12)}</span>
      </span>
    </Tooltip>
  );
}

export function ConnectorsScreen({ owner, connectors, webhooks, github, tally, tables, connect }: Props) {
  const t = useTranslations("connectors.ui");
  const loc = useUserLocale();
  const router = useRouter();
  const [open, setOpen] = useState<Open>();
  const [once, setOnce] = useState<Once>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [note, setNote] = useState<string>();
  const { pending, error, run } = useRun();
  const when = (at: Date | null) => (at ? t("lastWorked", { when: formatRelative(at.toISOString(), loc, Date.now()) }) : t("never"));
  const saved = (values?: Once) => {
    setOpen(undefined);
    setOnce(values);
    router.refresh();
  };
  const confirmThen = (c: Confirm) => setConfirm({ ...c, run: async () => { await c.run(); setConfirm(undefined); router.refresh(); } });

  const banner = connect === "slack" || connect === "github" ? t(`connected.${connect}`) : connect && t.has(`connectResult.${connect}`) ? t(`connectResult.${connect}`) : undefined;

  return (
    <div className="flex flex-col gap-8">
      {banner || note ? <p role="status" className="text-sm text-ink-2">{note ?? banner}</p> : null}
      <Problem text={error} />

      <section aria-labelledby="connections">
        <h2 id="connections" className="text-md font-semibold text-ink">{t("connections")}</h2>
        <ul>
          {connectors.map((c) => {
            const on = c.connections[0];
            const logo = LOGO[c.key];
            const oauth = c.key === "slack" || c.key === "github";
            return (
              <li key={c.key} className={rowClass}>
                <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-base font-medium text-ink">
                    {logo ? <ServiceLogo id={logo} size={20} /> : c.name}
                    <InfoTip text={c.purpose} />
                    <span className={chip(on?.status === "needs_attention")}>{t(`status.${on?.status ?? "none"}`)}</span>
                  </span>
                  {on ? (
                    <span className="text-sm break-words text-ink-3" suppressHydrationWarning>
                      {[logo ? on.name : on.name !== c.name ? on.name : null, c.reachKind === "channels" ? t("reachChannels") : t("reachTables", { count: ((on.reach as { tables?: string[] }).tables ?? []).length }), when(on.lastOkAt)].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                  {on?.lastError ? <span className="text-sm break-words text-danger-ink">{on.lastError}</span> : null}
                  {!on && c.missing.length ? <span className="text-sm break-words text-ink-3">{owner ? t("missingOwner", { keys: c.missing.join(", ") }) : t("missingAdmin")}</span> : null}
                </div>
                <div className="flex flex-wrap gap-1">
                  {!on ? (
                    c.missing.length || !c.configured ? null : oauth ? (
                      // A full page load: the route redirects to the service's own sign-in.
                      <Button asChild size="sm" className={touch}><a href={`/api/connectors/${c.key}`}>{t("connect")}</a></Button>
                    ) : (
                      <Button size="sm" className={touch} onClick={() => setOpen({ kind: "setup", key: c.key })}>{t("connect")}</Button>
                    )
                  ) : (
                    <>
                      {oauth && on.status === "needs_attention" && c.configured ? <Button asChild size="sm" className={touch}><a href={`/api/connectors/${c.key}`}>{t("reconnect")}</a></Button> : null}
                      {c.key === "github" || c.key === "tally" ? <Button size="sm" variant="ghost" className={touch} onClick={() => setOpen({ kind: "setup", key: c.key })}>{t("setUp")}</Button> : null}
                      {c.key === "tally" ? (
                        <Button size="sm" variant="ghost" className={touch} onClick={() => confirmThen({ title: t("tokenTitle", { name: c.name }), body: t("tokenBody"), action: t("newToken"), run: async () => { const { token } = await rotateTallyToken(on.id); setOnce([{ label: "token", value: token }]); } })}>{t("newToken")}</Button>
                      ) : null}
                      <Button size="sm" variant="ghost" className={touch} onClick={() => setOpen({ kind: "log", title: c.name, load: async () => (await connectorLog(on.id)).map((e) => ({ id: e.id, at: e.at, status: e.status, text: e.summary })) })}>{t("log")}</Button>
                      <Button size="sm" variant="ghost" className={touch} onClick={() => confirmThen({ title: t("disconnectTitle", { name: c.name }), body: t("disconnectBody"), action: t("disconnect"), run: () => disconnectConnector(on.id) })}>{t("disconnect")}</Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="webhooks">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="webhooks" className="text-md font-semibold text-ink">{t("webhooks")}</h2>
          <Button variant="primary" className={touch} onClick={() => setOpen({ kind: "webhook" })}>{t("newWebhook")}</Button>
        </div>
        {webhooks.length === 0 ? <p className="py-6 text-center text-sm text-ink-3">{t("noWebhooks")}</p> : null}
        <ul>
          {webhooks.map((w) => (
            <li key={w.id} className={rowClass}>
              <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                <span className="flex items-center gap-2 text-base font-medium text-ink">
                  <span className="min-w-0 truncate">{w.name}</span>
                  <span className={chip(w.status !== "active")}>{t(w.status === "active" ? "status.webhookActive" : "status.paused")}</span>
                </span>
                <span className="flex min-w-0 text-sm whitespace-pre text-ink-3">
                  <span className="shrink-0">{t(w.direction === "out" ? "outgoing" : "incoming")} · </span>
                  {w.url ? <Address url={w.url} /> : null}
                  <span className="shrink-0" suppressHydrationWarning>{`${w.url ? " · " : ""}${when(w.lastOkAt)}`}</span>
                </span>
                {w.lastError ? <span className="text-sm break-words text-danger-ink">{w.lastError}</span> : null}
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" className={touch} onClick={() => setOpen({ kind: "webhook", edit: w })}>{t("edit")}</Button>
                {w.direction === "out" ? (
                  <Button size="sm" variant="ghost" className={touch} disabled={pending || w.status !== "active"} onClick={() => run(async () => { await sendTestWebhook(w.id); setNote(t("testQueued")); router.refresh(); })}>{t("test")}</Button>
                ) : null}
                <Button size="sm" variant="ghost" className={touch} disabled={pending} onClick={() => run(async () => { await setWebhookPaused(w.id, w.status === "active"); router.refresh(); })}>{w.status === "active" ? t("pause") : t("resume")}</Button>
                <Button size="sm" variant="ghost" className={touch} onClick={() => setOpen({ kind: "log", title: w.name, load: async () =>
                  w.direction === "out"
                    ? (await webhookDeliveries(w.id)).map((d) => ({ id: d.id, at: d.createdAt, status: d.status, text: [d.event, d.responseStatus, t("attempts", { count: d.attempts }), d.error].filter(Boolean).join(" · ") }))
                    : (await webhookLog(w.id)).map((e) => ({ id: e.id, at: e.at, status: e.status, text: e.summary })) })}>{t("log")}</Button>
                <Button size="sm" variant="ghost" className={touch} onClick={() => confirmThen({ title: t("secretTitle", { name: w.name }), body: t("secretBody"), action: t("newSecret"), run: async () => { const made = await rotateWebhookSecret(w.id); setOnce([...(made.url ? [{ label: "address" as const, value: made.url }] : []), { label: "secret", value: made.secret }]); } })}>{t("newSecret")}</Button>
                <Button size="sm" variant="ghost" className={touch} onClick={() => confirmThen({ title: t("deleteTitle", { name: w.name }), body: t("deleteBody"), action: t("delete"), run: () => deleteWebhook(w.id) })}>{t("delete")}</Button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {open?.kind === "webhook" ? <WebhookDialog key={open.edit?.id ?? "new"} edit={open.edit} tables={tables} onClose={() => setOpen(undefined)} onSaved={saved} /> : null}
      {open?.kind === "log" ? <LogDialog title={open.title} load={open.load} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "setup" && open.key === "github" && github ? <GithubDialog settings={github} tables={tables} onClose={() => setOpen(undefined)} onSaved={saved} /> : null}
      {open?.kind === "setup" && open.key === "tally" ? <TallyDialog settings={tally} tables={tables} onClose={() => setOpen(undefined)} onSaved={saved} /> : null}
      {open?.kind === "setup" && (open.key === "exotel" || open.key === "knowlarity") ? <PhoneDialog provider={open.key} tables={tables} onClose={() => setOpen(undefined)} onSaved={saved} /> : null}
      {open?.kind === "setup" && open.key === "whatsapp" ? <WhatsappDialog tables={tables} onClose={() => setOpen(undefined)} onSaved={saved} /> : null}
      {confirm ? <ConfirmDialog {...confirm} onClose={() => setConfirm(undefined)} /> : null}
      {once ? <ShownOnce values={once} onClose={() => setOnce(undefined)} /> : null}
    </div>
  );
}

function LogDialog({ title, load, onClose }: { title: string; load: () => Promise<Entry[]>; onClose: () => void }) {
  const t = useTranslations("connectors.ui");
  const loc = useUserLocale();
  const [entries, setEntries] = useState<Entry[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    load().then(setEntries, () => setFailed(true));
    // Once, when the dialog opens: `load` is a new function on every render of the page behind.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={title}>
      {failed ? <Problem text={t("failed")} /> : !entries ? <p className="text-sm text-ink-3">{t("loading")}</p> : entries.length === 0 ? <p className="text-sm text-ink-3">{t("noEntries")}</p> : (
        <ul className="flex flex-col">
          {entries.map((e) => (
            <li key={e.id} className="border-b border-line-faint py-2 text-sm">
              <span className="num text-ink-3">{formatDate(e.at.toISOString(), loc, Intl.DateTimeFormat().resolvedOptions(), { dateStyle: "medium", timeStyle: "short" })}</span>{" "}
              <span className={chip(e.status === "failed" || e.status === "refused")}>{t.has(`entryStatus.${e.status}`) ? t(`entryStatus.${e.status}`) : e.status}</span>
              <p className="mt-0.5 break-words text-ink">{e.text}</p>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

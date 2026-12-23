"use client";

/* Settings ▸ Organisation ▸ API (7.7 SN-10, SN-11): tokens, switches, test connection, reference. The secret exists only in `secret` state. */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate, formatRelative } from "@/lib/format";
import { useEffect, useState, useTransition } from "react";
import { OPERATIONS } from "@/lib/api/scopes";
import { createApiToken, reassignApiToken, revokeApiToken, updateApiToken, listApiTokens, type ApiTokenView } from "@/server/api-token-actions";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, selectClass, Textarea } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { IconCheck, IconCopy } from "@/components/ui/icons";
import { apiPickerData, apiTokenActivity, saveApiSwitches } from "./api-screen-actions";
import { errorText } from "@/lib/refusal";
import { useCopy } from "@/lib/use-copy";

type Tok = Omit<ApiTokenView, "expiresAt" | "lastUsedAt" | "revokedAt" | "createdAt"> & { expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; createdAt: string };
type Picker = Awaited<ReturnType<typeof apiPickerData>>;
type Act = Awaited<ReturnType<typeof apiTokenActivity>>;
const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";
/** The browser's own locale and zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions();
/** An error's own words, else "Something went wrong". */
function useErrorText() {
  const t = useTranslations("settings.api");
  return (e: unknown) => errorText(e, t("somethingWentWrong"));
}
const EXPIRY_DAYS = [30, 90, 365];

export function ApiScreen({ initial, apiEnabled, expiryDays }: { initial: Tok[]; apiEnabled: boolean; expiryDays: number }) {
  const t = useTranslations("settings.api");
  const loc = useUserLocale();
  const msg = useErrorText();
  const day = (iso: string | null) => (iso ? formatDate(iso, loc, here(), { dateStyle: "medium" }) : t("never"));
  const scopeSummary = (tk: Tok) => {
    const tb = tk.scopes.filter((s) => s.type === "table").length, ts = tk.scopes.length - tb;
    return [tb && t("tableCount", { count: tb }), ts && t("teamspaceCount", { count: ts })].filter(Boolean).join(", ") || t("none");
  };
  const [tokens, setTokens] = useState(initial);
  const [on, setOn] = useState(apiEnabled);
  const [days, setDays] = useState(String(expiryDays));
  const [error, setError] = useState<string>();
  const [picker, setPicker] = useState<Picker>();
  const [form, setForm] = useState<{ edit?: Tok } | null>(null);
  const [secret, setSecret] = useState<{ name: string; token: string }>();
  const [dlg, setDlg] = useState<{ kind: "revoke" | "reassign" | "activity"; t: Tok } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => { apiPickerData().then(setPicker).catch(() => setError(t("couldntLoad"))); }, []);
  const refresh = async () => setTokens(JSON.parse(JSON.stringify(await listApiTokens())));
  const run = (fn: () => Promise<void>) => start(async () => { try { await fn(); setError(undefined); } catch (e) { setError(msg(e)); } });

  const setSwitch = (patch: { apiEnabled?: boolean; defaultTokenExpiryDays?: number }) =>
    run(async () => { const s = await saveApiSwitches(patch); setOn(s.apiEnabled); setDays(String(s.defaultTokenExpiryDays)); });

  return (
    <div className="flex flex-col gap-6">
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}

      <section className="flex flex-wrap items-center gap-x-8 gap-y-3 border-b border-line pb-6">
        <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
          <Switch checked={on} disabled={pending} aria-label={t("apiOn")} onChange={(e) => setSwitch({ apiEnabled: e.target.checked })} />
          {t("apiState", { state: on ? "on" : "off" })}
        </label>
        <label className="flex items-center gap-2 text-sm text-ink-2" title={t("usedWhenANew")}>
          {t("defaultExpiry")}
          <Input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} onBlur={() => { const n = Number(days); if (Number.isInteger(n) && n >= 1 && n <= 365) setSwitch({ defaultTokenExpiryDays: n }); else setDays(String(expiryDays)); }} className="w-20" aria-label={t("defaultExpiryInDays")} />
          {t("days")}
        </label>
        <Button variant="primary" className="ml-auto max-sm:h-11" onClick={() => setForm({})}>{t("newToken")}</Button>
      </section>

      {tokens.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-sm max-[767px]:block max-[767px]:min-w-0">
            <thead className="max-[767px]:hidden">
              <tr className="border-b border-line">{(["name", "owner", "mode", "reaches", "lastUsed", "expires", "status", ""] as const).map((h) => <th key={h} scope="col" className={th}>{h ? t(`column.${h}`) : ""}</th>)}</tr>
            </thead>
            <tbody className="max-[767px]:block">
              {tokens.map((tk) => (
                <tr key={tk.id} className={cx("border-b border-line-faint align-top max-[767px]:block max-[767px]:py-2", tk.status === "revoked" && "opacity-60")}>
                  <td className="px-2 py-2 text-ink max-[767px]:block"><span className="font-medium">{tk.name}</span> <code className="text-xs text-ink-3">{tk.prefix}…</code></td>
                  <td className="px-2 py-2 text-ink-2 max-[767px]:block">{tk.ownerName ?? "–"}</td>
                  <td className="px-2 py-2 text-ink-2 max-[767px]:inline-block">{tk.mode === "write" ? t("readAndWrite") : t("read")}</td>
                  <td className="px-2 py-2 text-ink-2 max-[767px]:inline-block" title={tk.scopes.map((s) => s.label).join(", ")}>{scopeSummary(tk)}</td>
                  <td className="px-2 py-2 whitespace-nowrap text-ink-2 max-[767px]:block">{tk.lastUsedAt ? <span suppressHydrationWarning>{formatRelative(tk.lastUsedAt, loc, Date.now())}</span> : t("neverUsed")}</td>
                  <td className="px-2 py-2 whitespace-nowrap text-ink-2 max-[767px]:inline-block" suppressHydrationWarning>{day(tk.expiresAt)}</td>
                  <td className="px-2 py-2 max-[767px]:inline-block"><span title={tk.pauseReason ?? undefined} className={cx("rounded-sm px-1.5 py-0.5 text-xs", tk.status === "active" ? "bg-hover text-ink-2" : "bg-hover text-danger-ink")}>{tk.status === "active" && tk.expiresAt && new Date(tk.expiresAt) < new Date() ? t("status.expired") : t(`status.${tk.status}`)}</span></td>
                  <td className="px-2 py-2 max-[767px]:block">
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" className="max-sm:h-11" onClick={() => setDlg({ kind: "activity", t: tk })}>{t("activity")}</Button>
                      {tk.status !== "revoked" ? (
                        <>
                          <Button size="sm" variant="ghost" className="max-sm:h-11" onClick={() => setForm({ edit: tk })}>{t("edit")}</Button>
                          <Button size="sm" variant="ghost" className="max-sm:h-11" onClick={() => setDlg({ kind: "reassign", t: tk })}>{t("reassign")}</Button>
                          <Button size="sm" variant="ghost" className="max-sm:h-11" onClick={() => setDlg({ kind: "revoke", t: tk })}>{t("revoke")}</Button>
                        </>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="py-6 text-center text-sm text-ink-3">{t("noTokensYet")}</p>}

      <TestConnection />
      <Reference />

      {form && picker ? (
        <TokenForm key={form.edit?.id ?? "new"} edit={form.edit} picker={picker} defaultDays={Number(days) || 90} onClose={() => setForm(null)}
          onSaved={async (s) => { setForm(null); if (s) setSecret(s); await refresh(); }} />
      ) : null}
      {secret ? <SecretDialog {...secret} onClose={() => setSecret(undefined)} /> : null}
      {dlg?.kind === "revoke" ? (
        <Dialog open onOpenChange={() => setDlg(null)} title={t("revokeName", { name: dlg.t.name })}
          footer={<><Button onClick={() => setDlg(null)}>{t("cancel")}</Button><Button variant="danger" disabled={pending} onClick={() => run(async () => { await revokeApiToken(dlg.t.id); setDlg(null); await refresh(); })}>{t("revoke")}</Button></>}>
          <p className="text-sm text-ink-2">{t("anythingUsingItStops")}</p>
        </Dialog>
      ) : null}
      {dlg?.kind === "reassign" && picker ? <Reassign t={dlg.t} people={picker.people} onClose={() => setDlg(null)} onDone={async () => { setDlg(null); await refresh(); }} /> : null}
      {dlg?.kind === "activity" ? <Activity t={dlg.t} onClose={() => setDlg(null)} /> : null}
    </div>
  );
}

function TokenForm({ edit, picker, defaultDays, onClose, onSaved }: { edit?: Tok; picker: Picker; defaultDays: number; onClose: () => void; onSaved: (secret?: { name: string; token: string }) => void }) {
  const t = useTranslations("settings.api");
  const msg = useErrorText();
  const [name, setName] = useState(edit?.name ?? "");
  const [mode, setMode] = useState<"read" | "write">(edit?.mode ?? "read");
  const [sel, setSel] = useState(new Set(edit?.scopes.map((s) => `${s.type}:${s.id}`) ?? []));
  const [q, setQ] = useState("");
  const loc = useUserLocale();
  const [description, setDescription] = useState(edit?.description ?? "");
  const [rate, setRate] = useState(String(edit?.rateLimitPerMin ?? 120));
  // "keep": leave an edited token's end date as it is. The default may be a number outside the three choices.
  const [exp, setExp] = useState(edit ? (edit.expiresAt ? "keep" : "never") : String(defaultDays));
  const days = !edit && !EXPIRY_DAYS.includes(defaultDays) ? [...EXPIRY_DAYS, defaultDays].sort((a, b) => a - b) : EXPIRY_DAYS;
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const items = [...picker.spaces.map((s) => ({ key: `teamspace:${s.id}`, label: s.label, kind: t("teamspace") })), ...picker.tables.map((x) => ({ key: `table:${x.id}`, label: x.label, kind: t("table") }))].filter((i) => i.label.toLowerCase().includes(q.toLowerCase()));
  const toggle = (k: string) => setSel((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });

  async function save() {
    setBusy(true); setErr(undefined);
    const scopes = [...sel].map((k) => { const [type, id] = k.split(":"); return { type: type as "table" | "teamspace", id }; });
    const expiresInDays = exp === "keep" ? undefined : exp === "never" ? null : Number(exp);
    const fields = { name, description: description.trim() || null, mode, scopes, rateLimitPerMin: Number(rate), expiresInDays };
    try {
      if (edit) { await updateApiToken(edit.id, fields); onSaved(); }
      else { const r = await createApiToken(fields); onSaved({ name, token: r.token }); }
    } catch (e) { setErr(msg(e)); setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={edit ? t("editToken") : t("newToken")}
      footer={<><Button onClick={onClose}>{t("cancel")}</Button><Button variant="primary" disabled={busy || !name.trim()} onClick={save}>{edit ? t("save") : t("create")}</Button></>}>
      {err ? <p role="alert" className="text-sm text-danger-ink">{err}</p> : null}
      <Field label={t("name")}>{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label={t("description")}>{(p) => <Textarea {...p} rows={2} value={description} maxLength={280} onChange={(e) => setDescription(e.target.value)} />}</Field>
      <Field label={t("mode")}>{(p) => <select {...p} value={mode} onChange={(e) => setMode(e.target.value as "read" | "write")} className={selectClass}><option value="read">{t("read")}</option><option value="write">{t("readAndWrite")}</option></select>}</Field>
      <Field label={t("expires")}>
        {(p) => (
          <select {...p} value={exp} onChange={(e) => setExp(e.target.value)} className={selectClass}>
            {edit?.expiresAt ? <option value="keep">{t("keepExpiry", { date: formatDate(edit.expiresAt, loc, here(), { dateStyle: "medium" }) })}</option> : null}
            {days.map((d) => <option key={d} value={d}>{t("expiryIn", { days: d })}</option>)}
            <option value="never">{t("never")}</option>
          </select>
        )}
      </Field>
      <Field label={t("rateLimit")}>{(p) => <Input {...p} type="number" inputMode="numeric" min={10} max={600} value={rate} onChange={(e) => setRate(e.target.value)} />}</Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink-2">{t("reachesPicked", { count: sel.size })}</span>
        <Input type="search" aria-label={t("searchTablesAndTeamspaces")} placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="max-h-48 overflow-auto rounded-sm border border-line">
          {items.map((i) => (
            <li key={i.key}><label className="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm text-ink hover:bg-hover md:min-h-8"><input type="checkbox" className="size-4 accent-(--accent)" checked={sel.has(i.key)} onChange={() => toggle(i.key)} /><span className="truncate">{i.label}</span><span className="ml-auto text-xs text-ink-3">{i.kind}</span></label></li>
          ))}
          {!items.length ? <li className="p-3 text-sm text-ink-3">{t("nothingFound")}</li> : null}
        </ul>
      </div>
    </Dialog>
  );
}

function SecretDialog({ name, token, onClose }: { name: string; token: string; onClose: () => void }) {
  const copy = useCopy();
  const t = useTranslations("settings.api");
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("nameCreated", { name })} footer={<Button variant="primary" onClick={onClose}>{t("done")}</Button>}>
      <div className="flex items-center gap-2">
        <code data-testid="api-secret" className="min-w-0 flex-1 rounded-sm bg-hover p-2 text-xs break-all text-ink">{token}</code>
        <Button aria-label={t("copyToken")} className="max-sm:h-11" onClick={async () => { if (await copy(token)) setCopied(true); }}>{copied ? <IconCheck size={16} /> : <IconCopy size={16} />}</Button>
      </div>
      <p className="text-sm font-medium text-ink">{t("copyItNowIt")}</p>
    </Dialog>
  );
}

function Reassign({ t: tk, people, onClose, onDone }: { t: Tok; people: Picker["people"]; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("settings.api");
  const msg = useErrorText();
  const [to, setTo] = useState(tk.ownerId);
  const [err, setErr] = useState<string>();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("reassignName", { name: tk.name })}
      footer={<><Button onClick={onClose}>{t("cancel")}</Button><Button variant="primary" disabled={to === tk.ownerId && tk.status === "active"} onClick={async () => { try { await reassignApiToken(tk.id, to); onDone(); } catch (e) { setErr(msg(e)); } }}>{t("reassign")}</Button></>}>
      {err ? <p role="alert" className="text-sm text-danger-ink">{err}</p> : null}
      <select aria-label={t("newOwner")} value={to} onChange={(e) => setTo(e.target.value)} className={selectClass}>{people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
    </Dialog>
  );
}

function Activity({ t: tk, onClose }: { t: Tok; onClose: () => void }) {
  const t = useTranslations("settings.api");
  const loc = useUserLocale();
  const [rows, setRows] = useState<Act>();
  useEffect(() => { apiTokenActivity(tk.id).then(setRows).catch(() => setRows([])); }, [tk.id]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("activityOf", { name: tk.name })} className="max-w-2xl">
      <p className="text-sm text-ink-3">{t("callsInTotal", { count: tk.useCount })}</p>
      {rows === undefined ? <p className="text-sm text-ink-3">{t("loading")}</p> : rows.length ? (
        <ul className="divide-y divide-line-faint text-sm">
          {rows.map((r, i) => (
            <li key={i} className="flex flex-wrap gap-x-3 py-1.5"><span className="w-20 text-ink-3" suppressHydrationWarning>{formatRelative(r.at, loc, Date.now())}</span><span className="text-ink">{r.operation ?? `${r.method ?? ""} ${r.path ?? ""}`}</span><span className={cx("ml-auto", (r.status ?? 0) >= 400 ? "text-danger-ink" : "text-ink-3")}>{r.status}{r.error ? ` ${r.error}` : ""}</span></li>
          ))}
        </ul>
      ) : <p className="text-sm text-ink-3">{t("noCallsYet")}</p>}
    </Dialog>
  );
}

function TestConnection() {
  const t = useTranslations("settings.api");
  const [tok, setTok] = useState("");
  const [res, setRes] = useState<{ ok: boolean; text: string }>();
  async function test() {
    setRes(undefined);
    try {
      const r = await fetch("/api/v1/me", { headers: { Authorization: `Bearer ${tok.trim()}` }, cache: "no-store" });
      setRes({ ok: r.ok, text: r.ok ? t("connected") : t("refused", { status: r.status }) });
    } catch { setRes({ ok: false, text: t("couldntReach") }); }
  }
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-6">
      <h2 className="text-md font-semibold text-ink">{t("testConnection")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="password" autoComplete="off" spellCheck={false} aria-label={t("tokenToTest")} placeholder={t("pasteAToken")} value={tok} onChange={(e) => setTok(e.target.value)} className="max-w-sm" />
        <Button disabled={!tok.trim()} className="max-sm:h-11" onClick={test}>{t("test")}</Button>
        {res ? <span role="status" className={cx("text-sm", res.ok ? "text-ink" : "text-danger-ink")}>{res.text}</span> : null}
      </div>
    </section>
  );
}

function Reference() {
  const t = useTranslations("settings.api");
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-6">
      <h2 className="text-md font-semibold text-ink">{t("reference")}</h2>
      <div className="grid gap-x-6 sm:grid-cols-2">
        {Object.entries(OPERATIONS).map(([name, op]) => (
          <div key={name} className="flex items-center justify-between border-b border-line-faint py-1.5 text-sm"><code className="text-ink">{name}</code><span className="text-xs text-ink-3">{op.mode === "write" ? t("toolWrite") : t("toolRead")}</span></div>
        ))}
      </div>
    </section>
  );
}

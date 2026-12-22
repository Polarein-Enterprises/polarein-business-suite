"use client";

/*
 * 7.8 GP-12: Settings ▸ Organisation ▸ General, the organisation defaults that had no control before. Time zone,
 * currency, date and number formats stay where they are (this page's form and Defaults).
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { InfoTip } from "@/components/ui/InfoTip";
import { Input, Textarea, selectClass } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { formatDate, type UserLocale } from "@/lib/format";
import type { GeneralSettings } from "@/lib/general-settings";
import { saveWorkspaceGeneralSettings } from "@/server/general/general-settings-actions";
import { AutoField, Section, saveOn, useAutosave } from "./org/autosave";

const DOMAIN = "workspace.googleDomain";
const TRASH = "workspace.trashDays";
const UPLOAD = "workspace.maxUploadMb";

type Props = {
  general: GeneralSettings;
  /** The stored default language, "" when none. */
  language: string;
  maxUploadMb: number;
  maxUploadCeiling: number;
  trashFrom: string | null;
  graceDays: number;
  languages: { code: string; nativeName: string }[];
  teamspaces: { id: string; name: string }[];
  locale: UserLocale;
};

export function GeneralDefaults(p: Props) {
  const t = useTranslations("generalSettings.defaults");
  const failed = useTranslations("generalSettings.tips");
  const router = useRouter();
  const initial = {
    "workspace.language": p.language,
    "invites.expiryDays": p.general["invites.expiryDays"],
    "invites.teamspaceIds": p.general["invites.teamspaceIds"].filter((id) => p.teamspaces.some((s) => s.id === id)),
    "welcome.enabled": p.general["welcome.enabled"],
    "login.message": p.general["login.message"],
    "support.contact": p.general["support.contact"],
    [UPLOAD]: String(p.maxUploadMb),
    [DOMAIN]: p.general[DOMAIN],
    [TRASH]: p.general[TRASH] as number,
  };
  const [v, setV] = useState(initial);
  const put = (patch: Partial<typeof initial>) => setV((o) => ({ ...o, ...patch }));
  const { status, commit } = useAutosave(initial, async (patch) => {
    const r = await saveWorkspaceGeneralSettings(UPLOAD in patch ? { [UPLOAD]: Number(patch[UPLOAD]) } : patch);
    if (r.ok) router.refresh();
    return r;
  });
  const save = <K extends keyof typeof initial>(key: K, value: (typeof initial)[K], error?: string | null) => {
    put({ [key]: value });
    commit(key, { [key]: value }, error);
  };

  /* The domain and the Trash period are confirmed first. */
  const [ask, setAsk] = useState<{ kind: "domain"; value: string } | { kind: "trash"; value: number } | null>(null);
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState<{ error?: string; note?: string; key?: string }>({});
  const [saved, setSaved] = useState({ domain: p.general[DOMAIN], trash: p.general[TRASH] as number });
  const [pending, start] = useTransition();
  const day = (at: string | number) => formatDate(at, p.locale, { locale: "en-IN", timeZone: "Asia/Kolkata" });
  const [firstRemoval, setFirstRemoval] = useState("");

  const send = (key: "domain" | "trash", patch: Record<string, unknown>, confirm?: string) =>
    start(async () => {
      const r = await saveWorkspaceGeneralSettings(patch, confirm).catch(() => ({ ok: false as const, error: failed("failed") }));
      if (!r.ok) return setAsked({ error: r.error, key });
      setSaved((s) => ({ ...s, [key]: Object.values(patch)[0] ?? "" }));
      if (key === "domain") put({ [DOMAIN]: String(Object.values(patch)[0] ?? "") }); // as stored: lower case, no @
      setAsked({ note: ("message" in r ? r.message : undefined) ?? t("saved"), key });
      setAsk(null);
      router.refresh();
    });
  const cancel = () => {
    put({ [DOMAIN]: saved.domain, [TRASH]: saved.trash });
    setAsk(null);
    setAsked({});
  };
  const note = (key: "domain" | "trash") =>
    asked.key === key && !ask ? (
      <p role="status" className={asked.error ? "text-sm text-danger-ink" : "text-sm text-ink-3"}>
        {asked.error ?? asked.note}
      </p>
    ) : null;

  const errors = Object.keys(initial).flatMap((k) => status(k).error ?? []);
  const languageName = (code: string) => p.languages.find((l) => l.code === code)?.nativeName ?? code;

  return (
    <Section title={t("title")}>
      <p role="alert" className="sr-only">
        {errors.join(" ")}
      </p>
      <div className="grid gap-4 min-[640px]:grid-cols-2">
        <AutoField label={t("language")} status={status("workspace.language")}>
          {(a) => (
            <select {...a} className={selectClass} value={v["workspace.language"]} onChange={(e) => save("workspace.language", e.target.value)}>
              <option value="">{t("notSet")}</option>
              {p.languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {languageName(l.code)}
                </option>
              ))}
            </select>
          )}
        </AutoField>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-end gap-1">
            <AutoField label={t("domain")} status={{}} className="flex-1">
              {(a) => (
                <Input
                  {...a}
                  value={v[DOMAIN]}
                  placeholder="example.com"
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={254}
                  onChange={(e) => put({ [DOMAIN]: e.target.value })}
                  {...saveOn((x) => {
                    const value = x.trim().toLowerCase().replace(/^@/, "");
                    if (value === saved.domain || pending) return;
                    setAsked({});
                    if (!value) return send("domain", { [DOMAIN]: "" });
                    setTyped("");
                    setAsk({ kind: "domain", value });
                  })}
                />
              )}
            </AutoField>
            <span className="grid h-11 place-items-center min-[768px]:h-8">
              <InfoTip text={t("domainTip")} />
            </span>
          </div>
          {note("domain")}
        </div>
        <AutoField label={t("expiry")} status={status("invites.expiryDays")}>
          {(a) => (
            <select {...a} className={selectClass} value={v["invites.expiryDays"]} onChange={(e) => save("invites.expiryDays", Number(e.target.value) as 7)}>
              {[7, 14, 30].map((n) => (
                <option key={n} value={n}>
                  {t("days", { count: n })}
                </option>
              ))}
            </select>
          )}
        </AutoField>
        <AutoField label={t("upload")} status={status(UPLOAD)}>
          {(a) => (
            <Input
              {...a}
              type="number"
              inputMode="numeric"
              min={1}
              max={p.maxUploadCeiling}
              className="num"
              value={v[UPLOAD]}
              onChange={(e) => put({ [UPLOAD]: e.target.value })}
              {...saveOn((x) => {
                const n = Number(x);
                commit(UPLOAD, { [UPLOAD]: x }, Number.isInteger(n) && n >= 1 && n <= p.maxUploadCeiling ? null : t("uploadRange", { max: p.maxUploadCeiling }));
              })}
            />
          )}
        </AutoField>
        <div className="flex min-w-0 flex-col gap-1.5">
          <AutoField label={t("trash")} status={{}} hint={p.trashFrom && saved.trash ? t("trashFrom", { date: day(p.trashFrom) }) : undefined}>
            {(a) => (
              <select
                {...a}
                className={selectClass}
                value={v[TRASH]}
                disabled={pending}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  put({ [TRASH]: value });
                  setAsked({});
                  if (!value) return send("trash", { [TRASH]: 0 });
                  setFirstRemoval(day(Date.now() + p.graceDays * 86_400_000));
                  setAsk({ kind: "trash", value });
                }}
              >
                <option value={0}>{t("never")}</option>
                {[7, 30, 90, 365].map((n) => (
                  <option key={n} value={n}>
                    {t("days", { count: n })}
                  </option>
                ))}
              </select>
            )}
          </AutoField>
          {note("trash")}
        </div>
        <AutoField label={t("support")} status={status("support.contact")}>
          {(a) => <Input {...a} value={v["support.contact"]} maxLength={120} onChange={(e) => put({ "support.contact": e.target.value })} {...saveOn((x) => commit("support.contact", { "support.contact": x.trim() }))} />}
        </AutoField>
        <AutoField label={t("message")} status={status("login.message")} className="min-[640px]:col-span-2">
          {(a) => <Textarea {...a} value={v["login.message"]} maxLength={280} onChange={(e) => put({ "login.message": e.target.value })} {...saveOn((x) => commit("login.message", { "login.message": x.trim() }))} />}
        </AutoField>
      </div>

      {p.teamspaces.length ? (
        <fieldset className="relative flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("teamspaces")}</legend>
          <span role="status" className="absolute top-0 right-0 text-sm text-ink-3">
            {status("invites.teamspaceIds").saved ? t("saved") : ""}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {p.teamspaces.map((s) => (
              <label
                key={s.id}
                className="inline-flex h-11 max-w-full cursor-pointer items-center rounded-sm border border-line-input px-3 text-sm text-ink-2 transition-colors select-none hover:bg-hover has-checked:border-accent has-checked:bg-accent-soft has-checked:text-ink has-focus-visible:outline-3 has-focus-visible:outline-(--accent-ring) min-[768px]:h-8 min-[768px]:px-2.5"
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={v["invites.teamspaceIds"].includes(s.id)}
                  onChange={(e) => {
                    const on = v["invites.teamspaceIds"];
                    save("invites.teamspaceIds", e.target.checked ? [...on, s.id] : on.filter((id) => id !== s.id));
                  }}
                />
                <span className="truncate">{s.name}</span>
              </label>
            ))}
          </div>
          {status("invites.teamspaceIds").error ? <p className="text-sm text-danger-ink">{status("invites.teamspaceIds").error}</p> : null}
        </fieldset>
      ) : null}

      <div className="flex items-center gap-3">
        <label className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm text-ink min-[768px]:min-h-8">
          <Switch checked={v["welcome.enabled"]} onChange={(e) => save("welcome.enabled", e.target.checked)} />
          {t("welcome")}
        </label>
        <span role="status" className="text-sm text-ink-3">
          {status("welcome.enabled").saved ? t("saved") : ""}
        </span>
        {status("welcome.enabled").error ? <span className="text-sm text-danger-ink">{status("welcome.enabled").error}</span> : null}
      </div>

      <Dialog
        open={ask !== null}
        onOpenChange={(o) => !o && cancel()}
        title={ask?.kind === "trash" ? t("trashTitle", { count: ask.value }) : t("domainTitle")}
        footer={
          <>
            <Button className="max-[767px]:h-11" onClick={cancel}>
              {t("cancel")}
            </Button>
            <Button
              className="max-[767px]:h-11"
              variant={ask?.kind === "trash" ? "danger" : "primary"}
              disabled={pending || (ask?.kind === "domain" && typed.trim().toLowerCase().replace(/^@/, "") !== ask.value)}
              onClick={() => (ask?.kind === "trash" ? send("trash", { [TRASH]: ask.value }) : ask && send("domain", { [DOMAIN]: ask.value }, typed))}
            >
              {t("confirm")}
            </Button>
          </>
        }
      >
        {ask?.kind === "trash" ? (
          <p className="text-sm text-ink">{t("trashFirst", { count: ask.value, date: firstRemoval })}</p>
        ) : ask ? (
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
            {t("domainRetype", { domain: ask.value })}
            <Input value={typed} autoFocus spellCheck={false} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
          </label>
        ) : null}
        {asked.error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {asked.error}
          </p>
        ) : null}
      </Dialog>
    </Section>
  );
}

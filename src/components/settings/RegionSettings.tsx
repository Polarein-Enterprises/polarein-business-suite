"use client";

/*
 * 7.8 GP-11, GP-13: My account ▸ Preferences. Language, tips and the welcome replay, plus the pieces SettingsEditor
 * shows beside its own time zone, date, week start, number and currency rows (those rows stay the one place for them).
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { selectClass } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { cx } from "@/components/ui/cx";
import { formatDateTime, formatNumber, resolveUserLocale } from "@/lib/format";
import { saveMyGeneralSettings } from "@/server/general/general-settings-actions";
import { resetWelcome } from "@/server/general/welcome-actions";

type Props = {
  language: string;
  firmLanguage: string;
  languages: { code: string; nativeName: string }[];
  hideTips: boolean;
  tips: boolean;
  replay: boolean;
  /** The line under the language field, as it was on this page before. */
  hint: ReactNode;
};

export function RegionSettings(p: Props) {
  const t = useTranslations("generalSettings");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [language, setLanguage] = useState(p.language);
  const [hideTips, setHideTips] = useState(p.hideTips);
  const [status, setStatus] = useState<{ error?: string; saved?: boolean }>({});
  const name = (code: string) => (code === "en" ? t("language.english") : (p.languages.find((l) => l.code === code)?.nativeName ?? code));

  /** The control keeps the new value when the save fails, with the reason beside it: choosing again retries. */
  const save = (patch: Record<string, unknown>) =>
    start(async () => {
      setStatus({});
      const r = await saveMyGeneralSettings(patch).catch(() => ({ ok: false as const, error: t("tips.failed") }));
      setStatus(r.ok ? { saved: true } : { error: r.error });
      if (r.ok) router.refresh();
    });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="settings-language" className="text-sm font-medium text-ink-2">
          {t("language.label")}
        </label>
        <select
          id="settings-language"
          value={language}
          aria-describedby="settings-language-hint"
          onChange={(e) => {
            setLanguage(e.target.value);
            save({ "general.language": e.target.value || null });
          }}
          className={cx(selectClass, "min-[640px]:max-w-80")}
        >
          <option value="">{t("language.workspace", { name: name(p.firmLanguage) })}</option>
          {p.languages.map((l) => (
            <option key={l.code} value={l.code}>
              {name(l.code)}
            </option>
          ))}
        </select>
        <p id="settings-language-hint" className="text-sm text-ink-3">
          {p.hint}
        </p>
      </div>
      {p.tips || p.replay ? (
        <div role="group" aria-label={t("tips.title")} className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {p.tips ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink min-[768px]:min-h-8">
              <Switch
                checked={hideTips}
                onChange={(e) => {
                  setHideTips(e.target.checked);
                  save({ "general.hideTips": e.target.checked || null });
                }}
              />
              {t("tips.hide")}
            </label>
          ) : null}
          {p.replay ? (
            <Button
              className="max-[767px]:h-11"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await resetWelcome().catch(() => ({ ok: false as const, error: t("tips.failed") }));
                  if (r.ok) router.push("/welcome");
                  else setStatus({ error: r.error });
                })
              }
            >
              {t("tips.replay")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <p role="status" className={cx("-mt-2 min-h-[18px] text-sm", status.error ? "text-danger-ink" : "text-ink-3")}>
        {status.error ?? (status.saved ? t("tips.saved") : "")}
      </p>
    </div>
  );
}

/** The first option of a date or number select: nothing stored, so the level above (or each screen's own output) applies. */
export function UnsetOption({ person, value }: { person: boolean; value: string }) {
  const t = useTranslations("generalSettings.format");
  return <option value="">{person ? t("same", { value }) : t("builtin", { value })}</option>;
}

/** A date and an amount as format.ts prints them with these choices. Drawn after mount: "now" differs on the server. */
export function FormatExample({ mine, firm }: { mine: Record<string, unknown>; firm: Record<string, unknown> }) {
  const t = useTranslations("generalSettings.format");
  const [now, setNow] = useState<number>();
  useEffect(() => setNow(Date.now()), []);
  if (!now) return null;
  const loc = resolveUserLocale(mine, firm);
  const currency = String(mine["tables.currency"] ?? firm["tables.currency"] ?? "INR");
  return (
    <p className="py-3 text-sm text-ink-3">
      {t("example")}
      <output className="num ml-3 text-ink">
        {formatDateTime(now, loc, { locale: "en-IN", timeZone: "Asia/Kolkata" })} · {formatNumber(1234567.5, loc, "en-IN", { style: "currency", currency })}
      </output>
    </p>
  );
}

const canonical = (zone: string) => {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return zone;
  }
};

/** Shown only when the browser's zone differs from the one in use. */
export function UseComputerZone({ current, onUse }: { current: string; onUse: (zone: string) => void }) {
  const t = useTranslations("generalSettings.format");
  const [zone, setZone] = useState("");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  if (!zone || canonical(current) === canonical(zone)) return null;
  return (
    <button type="button" onClick={() => onUse(zone)} className="min-h-11 w-fit rounded-xs text-sm font-medium text-accent-text hover:underline min-[768px]:min-h-0">
      {t("useComputer", { zone })}
    </button>
  );
}

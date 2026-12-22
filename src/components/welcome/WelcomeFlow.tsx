"use client";

/*
 * 7.8 GP-8: the four welcome steps. Each "Next" saves on its own, so closing the tab resumes where it was. A full screen on
 * phones with the buttons at the bottom, a card on larger screens. Skip is on every step.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Button, IconButton } from "@/components/ui/Button";
import { IconInfo } from "@/components/ui/icons";
import { checkClass, Field, Input, selectClass } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { CHOICES } from "@/lib/appearance";
import { formatDate, formatDateTime } from "@/lib/format";
import { finishWelcome, getWelcome, saveWelcomeStep } from "@/server/general/welcome-actions";
import { joinTeamspace } from "@/server/teamspace-join-actions";
import { SKIPPED_NOTE } from "./Coach";
import { Tour } from "./Tour";

type Welcome = Awaited<ReturnType<typeof getWelcome>>;
type Space = { id: string; name: string; iconEmoji: string | null; iconUrl: string | null; description: string | null; members: number };
type Region = Welcome["mine"];

const never = () => () => {};

export function WelcomeFlow({ welcome, teamspaces, home }: { welcome: Welcome; teamspaces: Space[]; home: string }) {
  const t = useTranslations("welcome");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  // Fixed at the start: joining empties the list, which mustn't renumber the steps under the person.
  const [spaces] = useState(teamspaces);
  const [steps] = useState(() => (["profile", "region", "teamspaces", "tour"] as const).filter((s) => s !== "teamspaces" || teamspaces.length > 0));
  const [step, setStep] = useState<(typeof steps)[number]>(() => (steps.includes(welcome.step) ? welcome.step : "tour"));
  const [name, setName] = useState(welcome.name);
  const [region, setRegion] = useState<Region>(welcome.mine);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [joined, setJoined] = useState<Set<string>>(new Set());
  // The browser's zone and the current time exist only in the browser, so the server prints neither.
  const browserZone = useSyncExternalStore(never, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => "");
  const [now] = useState(() => Date.now());
  const zones = useSyncExternalStore(never, allZones, noZones);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);

  const go = (from: (typeof steps)[number]) => {
    setStep(steps[Math.min(steps.indexOf(from) + 1, steps.length - 1)]!);
    router.refresh();
  };

  const next = () =>
    start(async () => {
      setError(undefined);
      if (step === "teamspaces") {
        const done = new Set(joined);
        for (const id of picked) {
          if (done.has(id)) continue;
          const r = await joinTeamspace(id);
          if (!r.ok) {
            setJoined(done);
            return setError(`${spaces.find((s) => s.id === id)?.name}: ${r.error}`);
          }
          done.add(id);
        }
        setJoined(done);
      }
      const r = step === "profile" ? await saveWelcomeStep("profile", { name }) : step === "region" ? await saveWelcomeStep("region", region) : await saveWelcomeStep(step);
      if (!r.ok) return setError(r.error);
      go(step);
    });

  const end = (outcome: "completed" | "skipped") =>
    start(async () => {
      setError(undefined);
      const r = await finishWelcome(outcome);
      if (!r.ok) return setError(r.error);
      if (outcome === "skipped") sessionStorage.setItem(SKIPPED_NOTE, "1");
      router.replace(home);
    });

  if (step === "tour") return <Tour pending={pending} error={error} onFinish={() => end("completed")} onSkip={() => end("skipped")} />;

  const set = (patch: Partial<Region>) => setRegion((r) => ({ ...r, ...patch }));
  const zone = region.timeZone || welcome.firm.timeZone;
  const dateFormat = region.dateFormat || welcome.firm.dateFormat;
  const timeFormat = region.timeFormat || welcome.firm.timeFormat;
  const locale = { language: region.language || welcome.firm.language, timeZone: zone, dateFormat: dateFormat as "dmy", timeFormat: timeFormat as "24h" };
  const today = { locale: "en-IN", timeZone: zone };

  const radios = (key: "dateFormat" | "timeFormat", label: string, value: string, options: { value: string; label: string }[]) => (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium text-ink-2">{label}</legend>
      <div className="grid grid-cols-2 gap-x-3">
        {options.map((o) => (
          <label key={o.value} className="flex min-h-8 cursor-pointer items-center gap-2 text-base text-ink pointer-coarse:min-h-11">
            <input type="radio" name={key} className={checkClass} checked={value === o.value} onChange={() => set({ [key]: o.value })} />
            <span className="num">{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <main className="flex min-h-dvh flex-col sm:items-center sm:justify-center sm:p-6">
      <form
        aria-busy={pending || undefined}
        className="flex flex-1 flex-col sm:w-full sm:max-w-md sm:flex-none sm:rounded-lg sm:border sm:border-line sm:bg-surface-raised sm:shadow-xs"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) next();
        }}
      >
        <div className="flex flex-1 flex-col gap-5 p-5 sm:p-6">
          <div className="flex flex-col gap-1">
            <p className="num text-xs text-ink-3">{t("flow.count", { current: steps.indexOf(step) + 1, total: steps.length })}</p>
            <h1 ref={heading} tabIndex={-1} className="text-title font-semibold outline-none">
              {t(`${step}.title`)}
            </h1>
          </div>

          {step === "profile" ? (
            <>
              <div className="flex items-center gap-3">
                <Avatar name={name} url={welcome.avatarUrl ?? undefined} size="xl" />
                {welcome.avatarUrl ? null : <IconButton label={t("profile.pictureTip")} size="sm" className="pointer-coarse:size-11" icon={<IconInfo size={14} />} />}
              </div>
              <Field label={t("profile.name")}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />}</Field>
            </>
          ) : null}

          {step === "region" ? (
            <>
              <Field label={t("region.language")}>
                {(p) => (
                  <select {...p} className={selectClass} value={region.language} onChange={(e) => set({ language: e.target.value })}>
                    <option value="">{t("region.firmLanguage", { name: welcome.languages.find((l) => l.code === welcome.firm.language)?.nativeName ?? "English" })}</option>
                    {welcome.languages.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.nativeName}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <div className="flex flex-col gap-1.5">
                <Field label={t("region.timeZone")}>
                  {(p) => (
                    <select {...p} className={selectClass} value={region.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
                      <option value="">{t("region.firmZone", { zone: welcome.firm.timeZone })}</option>
                      {[...new Set([region.timeZone, browserZone, ...zones].filter(Boolean))].map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                {browserZone && canonical(browserZone) !== canonical(zone) ? (
                  <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
                    {t("region.computer", { zone: browserZone })}
                    <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => set({ timeZone: browserZone })}>
                      {t("region.useComputer")}
                    </Button>
                  </p>
                ) : null}
              </div>
              {radios("dateFormat", t("region.dateFormat"), dateFormat, CHOICES["tables.dateFormat"].map(([value]) => ({ value, label: formatDate(now, { ...locale, dateFormat: value }, today) })))}
              {radios("timeFormat", t("region.timeFormat"), timeFormat, [{ value: "24h", label: t("region.hours24") }, { value: "12h", label: t("region.hours12") }])}
              <p role="status" className="num rounded-sm bg-field px-3 py-2 text-base text-ink">
                {t("region.preview", { when: formatDateTime(now, locale, today) })}
              </p>
            </>
          ) : null}

          {step === "teamspaces" ? (
            <ul className="flex max-h-[50dvh] flex-col divide-y divide-line overflow-y-auto">
              {spaces.map((s) => (
                <li key={s.id}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
                    <input
                      type="checkbox"
                      className={checkClass}
                      checked={picked.has(s.id)}
                      disabled={joined.has(s.id)}
                      onChange={() => setPicked((p) => (p.has(s.id) ? new Set([...p].filter((x) => x !== s.id)) : new Set(p).add(s.id)))}
                    />
                    <TeamspaceIcon emoji={s.iconEmoji} url={s.iconUrl} size={20} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-base font-medium text-ink">{s.name}</span>
                      {s.description ? <span className="line-clamp-1 text-sm text-ink-3">{s.description}</span> : null}
                    </span>
                    <span className="num shrink-0 text-sm text-ink-3">{t("teamspaces.members", { count: s.members })}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
        </div>
        <div className="sticky bottom-0 flex justify-between gap-2 border-t border-line bg-canvas px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:rounded-b-lg sm:bg-surface-raised sm:px-6 sm:pb-3">
          <Button variant="ghost" size="lg" className="pointer-coarse:h-11" disabled={pending} onClick={() => end("skipped")}>
            {t("flow.skip")}
          </Button>
          <Button type="submit" variant="primary" size="lg" className="pointer-coarse:h-11" disabled={pending}>
            {pending ? t("flow.saving") : t("flow.next")}
          </Button>
        </div>
      </form>
    </main>
  );
}

const EMPTY: string[] = [];
let ZONES: string[] | undefined;
const allZones = () => (ZONES ??= Intl.supportedValuesOf("timeZone"));
const noZones = () => EMPTY;
/** Old and new names of one zone (Asia/Calcutta, Asia/Kolkata) are the same zone. */
const canonical = (timeZone: string) => new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;

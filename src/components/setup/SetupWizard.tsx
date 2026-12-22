"use client";

/*
 * 7.8 GP-3: /setup up to the first owner's sign-in (the code, then steps 1 to 3); AfterClaim has steps 4 to 7. Server:
 * src/server/setup-actions.ts. No field has a `name`, so a form sent before the page is live puts nothing in the address.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { InfoTip } from "@/components/ui/InfoTip";
import { Field, Input, selectClass } from "@/components/ui/Input";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import type { SetupCheckResult } from "@/lib/setup/checks-types";
import { cleanDomain } from "@/lib/setup/domain";
import type { FirmDraft, SetupStep } from "@/lib/setup/steps";
import { runSetupCheck, saveSetupStep, verifySetupToken, type SetupView } from "@/server/setup-actions";
import { AfterClaim, type AfterClaimData } from "./AfterClaim";
import { backStep, firmErrors } from "./logic";
import { Alert, CheckList, StepFrame, useAction } from "./parts";

export type Language = { code: string; name: string };
type Wizard = Extract<SetupView, { view: "wizard" }>;

export function SetupWizard({ view, languages, after, wrongDomain }: { view: SetupView; languages: Language[]; after: AfterClaimData | null; wrongDomain: boolean }) {
  if (view.view === "token") return <TokenStep />;
  if (after && view.admin) return <AfterClaim start={view.step} admin={view.admin} data={after} />;
  return <BeforeClaim view={view} languages={languages} wrongDomain={wrongDomain} />;
}

function TokenStep() {
  const t = useTranslations("setup.token");
  const [token, setToken] = useState("");
  const { pending, error, setError, run } = useAction();
  return (
    <StepFrame title={t("title")} focus={false}>
      <form
        method="post"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const r = await verifySetupToken(token);
            if (r && !r.ok) setError(r.error);
          });
        }}
      >
        <Field
          label={
            <span className="inline-flex items-center gap-1">
              {t("label")} <InfoTip text={t("help")} />
            </span>
          }
        >
          {(p) => <Input {...p} type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} autoFocus required aria-invalid={error ? true : undefined} />}
        </Field>
        <Alert>{error}</Alert>
        <Button type="submit" variant="primary" size="lg" loading={pending} disabled={!token.trim()}>
          {t("start")}
        </Button>
      </form>
    </StepFrame>
  );
}

function BeforeClaim({ view, languages, wrongDomain }: { view: Wizard; languages: Language[]; wrongDomain: boolean }) {
  const [step, setStep] = useState<SetupStep>(view.step);
  const [firm, setFirm] = useState<FirmDraft>({ name: "", googleDomain: "", timezone: "Asia/Kolkata", language: languages[0]?.code ?? "en", ...view.draft });
  const back = backStep(step);
  const goBack = back ? () => setStep(back) : undefined;
  if (step === "firm") return <FirmStep key={step} firm={firm} setFirm={setFirm} languages={languages} onNext={setStep} />;
  if (step === "google") return <GoogleStep key={step} onNext={setStep} onBack={goBack!} />;
  return <AdminStep key="admin" domain={cleanDomain(firm.googleDomain) ?? firm.googleDomain} wrongDomain={wrongDomain} onBack={goBack!} />;
}

export function Actions({ onBack, children }: { onBack?: () => void; children: React.ReactNode }) {
  const t = useTranslations("setup.common");
  return (
    <div className="flex items-center justify-between gap-2">
      {onBack ? (
        <Button variant="ghost" size="lg" onClick={onBack}>
          {t("back")}
        </Button>
      ) : (
        <span />
      )}
      <div className="flex flex-wrap justify-end gap-2">{children}</div>
    </div>
  );
}

function FirmStep({ firm, setFirm, languages, onNext }: { firm: FirmDraft; setFirm: (f: FirmDraft) => void; languages: Language[]; onNext: (s: SetupStep) => void }) {
  const t = useTranslations("setup.firm");
  const common = useTranslations("setup.common");
  const { pending, error, setError, run } = useAction();
  const [left, setLeft] = useState<string[]>([]);
  // Zone names differ a little between the server's and the browser's engine, so the list is filled after mount.
  const [zones, setZones] = useState<string[]>([]);
  useEffect(() => setZones(Intl.supportedValuesOf("timeZone")), []);
  const bad = firmErrors(firm, languages.map((l) => l.code));
  const set = (key: keyof FirmDraft) => (e: { target: { value: string } }) => setFirm({ ...firm, [key]: e.target.value });
  const leave = (key: keyof FirmDraft) => () => setLeft((l) => [...l, key]);
  const problem = (key: "name" | "googleDomain" | "timezone") => (bad.has(key) && left.includes(key) ? t(`error.${key}`) : undefined);
  return (
    <StepFrame step="firm" title={t("title")}>
      <form
        method="post"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (bad.size) return;
          run(async () => {
            const r = await saveSetupStep("firm", firm);
            if (!r) return;
            if (r.ok) onNext(r.step);
            else setError(r.error);
          });
        }}
      >
        <Field label={t("name")} error={problem("name")}>
          {(p) => <Input {...p} value={firm.name} onChange={set("name")} onBlur={leave("name")} maxLength={80} autoComplete="organization" />}
        </Field>
        <Field
          label={
            <span className="inline-flex items-center gap-1">
              {t("domain")} <InfoTip text={t("domainHelp")} />
            </span>
          }
          error={problem("googleDomain")}
        >
          {(p) => (
            <div className="flex items-center gap-2">
              <span aria-hidden className="text-ink-3">
                @
              </span>
              <Input {...p} value={firm.googleDomain} onChange={set("googleDomain")} onBlur={leave("googleDomain")} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="example.com" />
            </div>
          )}
        </Field>
        <Field label={t("timezone")} error={problem("timezone")}>
          {(p) => <Input {...p} value={firm.timezone} onChange={set("timezone")} onBlur={leave("timezone")} list="setup-zones" spellCheck={false} />}
        </Field>
        <datalist id="setup-zones">
          {zones.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        <Field label={t("language")}>
          {(p) => (
            <select {...p} value={firm.language} onChange={set("language")} className={selectClass}>
              {languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Alert>{error}</Alert>
        <Actions>
          <Button type="submit" variant="primary" size="lg" loading={pending} disabled={bad.size > 0}>
            {common("continue")}
          </Button>
        </Actions>
      </form>
    </StepFrame>
  );
}

function GoogleStep({ onNext, onBack }: { onNext: (s: SetupStep) => void; onBack: () => void }) {
  const t = useTranslations("setup.google");
  const common = useTranslations("setup.common");
  const [result, setResult] = useState<SetupCheckResult | null>(null);
  const check = useAction();
  const save = useAction();
  const { run } = check;
  const again = useCallback(() => run(async () => setResult((await runSetupCheck("google")) ?? null)), [run]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => again(), []);
  return (
    <StepFrame step="google" title={t("title")}>
      <div className="flex justify-center">
        <ServiceLogo id="google" size={28} />
      </div>
      <div aria-live="polite" aria-busy={check.pending}>
        {result ? <CheckList results={[result]} /> : <p className="text-center text-sm text-ink-3">{check.error ? null : common("checking")}</p>}
      </div>
      <Alert>{check.error ?? save.error}</Alert>
      <Actions onBack={onBack}>
        <Button size="lg" loading={check.pending} onClick={again}>
          {common("checkAgain")}
        </Button>
        <Button
          variant="primary"
          size="lg"
          loading={save.pending}
          disabled={result?.status !== "passed"}
          onClick={() =>
            save.run(async () => {
              const r = await saveSetupStep("google");
              if (!r) return;
              if (r.ok) onNext(r.step);
              else save.setError(r.error);
            })
          }
        >
          {common("continue")}
        </Button>
      </Actions>
    </StepFrame>
  );
}

function AdminStep({ domain, wrongDomain, onBack }: { domain: string; wrongDomain: boolean; onBack: () => void }) {
  const t = useTranslations("setup.admin");
  return (
    <StepFrame step="admin" title={t("title")}>
      <Alert>{wrongDomain ? t("wrongDomain", { domain }) : null}</Alert>
      {wrongDomain ? null : <p className="text-center text-sm text-ink-2">{t("domain", { domain })}</p>}
      <Button asChild size="lg">
        {/* A plain link: the Google round trip is a full-page navigation. The second click of a double click is dropped. */}
        <a href="/api/auth/google?next=/setup" onClick={(e) => e.detail > 1 && e.preventDefault()}>
          <ServiceLogo id="google" size={16} decorative /> {wrongDomain ? t("another") : t("signIn")}
        </a>
      </Button>
      <Actions onBack={onBack}>{null}</Actions>
    </StepFrame>
  );
}

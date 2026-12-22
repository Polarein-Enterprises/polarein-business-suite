"use client";

/*
 * 7.8 GP-3: steps 4 to 7, once the first owner is signed in: email and checks, teamspaces, people, finish. They write through
 * the ordinary settings actions, so everything here can also be done later from Settings.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Field, Input, Textarea, checkClass, selectClass } from "@/components/ui/Input";
import { InfoTip } from "@/components/ui/InfoTip";
import { Segmented } from "@/components/ui/Segmented";
import { canFinishSetup, toFixLater, type SetupCheckResult } from "@/lib/setup/checks-types";
import type { SetupStep } from "@/lib/setup/steps";
import { ORG_ROLES, type OrgRole } from "@/lib/org";
import { createTeamspace } from "@/server/actions";
import { createInvitations, type InviteRow } from "@/server/general/invitation-actions";
import { saveEmailSettings, sendTestEmail, type EmailSettings } from "@/server/send-actions";
import { completeSetup, getSetupChecks, saveSetupStep } from "@/server/setup-actions";
import { backStep } from "./logic";
import { Alert, CheckList, StepFrame, useAction } from "./parts";
import { Actions } from "./SetupWizard";

export type AfterClaimData = { email: EmailSettings; teamspaces: { id: string; name: string }[] };
type Admin = { name: string; email: string };
type Go = { onNext: (s: SetupStep) => void };

export function AfterClaim({ start, admin, data }: { start: SetupStep; admin: Admin; data: AfterClaimData }) {
  const t = useTranslations("setup.common");
  const [step, setStep] = useState<SetupStep>(start);
  const back = backStep(step);
  const onBack = back ? () => setStep(back) : undefined;
  return (
    <div className="flex w-full flex-col gap-5">
      {step === "email" ? <EmailStep key={step} initial={data.email} onNext={setStep} /> : null}
      {step === "teamspaces" ? <TeamspaceStep key={step} existing={data.teamspaces} onNext={setStep} onBack={onBack!} /> : null}
      {step === "people" ? <PeopleStep key={step} teamspaces={data.teamspaces} onNext={setStep} onBack={onBack!} /> : null}
      {step === "finish" ? <FinishStep key={step} onBack={onBack!} /> : null}
      <p className="text-center text-xs break-words text-ink-3">{t("signedIn", { name: admin.name, email: admin.email })}</p>
    </div>
  );
}

/** Saves the step as done and moves on. */
function useNext(step: SetupStep, onNext: (s: SetupStep) => void) {
  const action = useAction();
  const next = async () => {
    const r = await saveSetupStep(step);
    if (!r) return;
    if (r.ok) onNext(r.step);
    else action.setError(r.error);
  };
  return { ...action, next };
}

function useChecks() {
  const [results, setResults] = useState<SetupCheckResult[] | null>(null);
  const action = useAction();
  const { run } = action;
  const load = useCallback(() => run(async () => setResults((await getSetupChecks()) ?? null)), [run]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => load(), []);
  return { results, load, pending: action.pending, error: action.error };
}

function Checks({ checks }: { checks: ReturnType<typeof useChecks> }) {
  const t = useTranslations("setup.common");
  return (
    <div className="flex flex-col gap-2" aria-live="polite" aria-busy={checks.pending}>
      {checks.results ? <CheckList results={checks.results} /> : checks.error ? null : <p className="text-center text-sm text-ink-3">{t("checking")}</p>}
      <Alert>{checks.error}</Alert>
      <Button variant="ghost" size="sm" className="self-center" loading={checks.pending} onClick={checks.load}>
        {t("checkAgain")}
      </Button>
    </div>
  );
}

function EmailStep({ initial, onNext }: { initial: EmailSettings } & Go) {
  const t = useTranslations("setup.email");
  const common = useTranslations("setup.common");
  const [smtp, setSmtp] = useState({ ...initial.smtp, port: String(initial.smtp.port), password: "" });
  const [saved, setSaved] = useState(initial.smtp.passwordSaved);
  const [dirty, setDirty] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const checks = useChecks();
  const { pending, error, setError, run, next } = useNext("email", onNext);
  const [doing, setDoing] = useState<"test" | "next">("test");

  const set = (key: keyof typeof smtp) => (e: { target: { value: string } }) => {
    setSmtp((s) => ({ ...s, [key]: e.target.value }));
    setDirty(true);
    setSent(null);
  };
  const save = async () => {
    const { passwordSaved: _, port, ...rest } = smtp;
    const r = await saveEmailSettings({ mode: "smtp", smtp: { ...rest, port: Number(port) } });
    if (!r) return false;
    if (!r.ok) return setError(r.error), false;
    if (smtp.password) setSaved(true);
    setSmtp((s) => ({ ...s, password: "" }));
    setDirty(false);
    return true;
  };
  const test = (e: FormEvent) => {
    e.preventDefault();
    setDoing("test");
    setSent(null);
    run(async () => {
      if (!(await save())) return;
      const r = await sendTestEmail();
      if (r && !r.ok) setError(r.error);
      else if (r) setSent(t("sent", { to: initial.myEmail }));
      checks.load();
    });
  };
  // Typed but untested fields are saved on the way out, not lost. An empty server name means "skip".
  const proceed = () => {
    setDoing("next");
    run(async () => {
      if (dirty && smtp.host.trim() && !(await save())) return;
      await next();
    });
  };
  const field = (key: "host" | "port" | "user" | "password" | "fromName" | "fromAddress", props: React.ComponentProps<typeof Input> = {}, className?: string) => (
    <Field label={t(`field.${key}`)} className={className}>
      {(p) => <Input {...p} value={smtp[key]} onChange={set(key)} spellCheck={false} autoComplete="off" {...props} />}
    </Field>
  );

  return (
    <StepFrame step="email" title={t("title")}>
      <form method="post" className="grid gap-3 min-[480px]:grid-cols-2" onSubmit={test}>
        {field("host", { placeholder: "smtp.example.com" }, "min-[480px]:col-span-2")}
        {field("port", { inputMode: "numeric" })}
        <Field label={t("field.security")}>
          {(p) => (
            <select
              {...p}
              value={smtp.secure ? "tls" : "starttls"}
              onChange={(e) => {
                setSmtp((s) => ({ ...s, secure: e.target.value === "tls" }));
                setDirty(true);
              }}
              className={selectClass}
            >
              <option value="starttls">STARTTLS</option>
              <option value="tls">TLS</option>
            </select>
          )}
        </Field>
        {field("user")}
        {field("password", { type: "password", autoComplete: "new-password", placeholder: saved ? t("passwordSaved") : "" })}
        {field("fromName")}
        {field("fromAddress", { type: "email" })}
        <div className="flex flex-col gap-2 min-[480px]:col-span-2">
          <Button type="submit" size="lg" loading={pending && doing === "test"} disabled={!smtp.host.trim() || !smtp.fromAddress.trim()}>
            {t("test")}
          </Button>
          <p role="status" className="text-center text-sm text-success-ink empty:hidden">
            {sent}
          </p>
          <Alert>{error}</Alert>
        </div>
      </form>
      <Checks checks={checks} />
      <Actions>
        <Button variant="primary" size="lg" loading={pending && doing === "next"} onClick={proceed}>
          {common("continue")}
        </Button>
      </Actions>
    </StepFrame>
  );
}

type Visibility = "open" | "closed" | "private";
type Draft = { name: string; on: boolean; visibility: Visibility; done: boolean; error?: string };

function TeamspaceStep({ existing, onNext, onBack }: { existing: AfterClaimData["teamspaces"]; onBack: () => void } & Go) {
  const t = useTranslations("setup.teamspaces");
  const common = useTranslations("setup.common");
  const [rows, setRows] = useState<Draft[]>(() => {
    const made = existing.map((s): Draft => ({ name: s.name, on: true, visibility: "open", done: true }));
    const has = (name: string) => made.some((m) => m.name.toLowerCase() === name.toLowerCase());
    const fresh = [t("everyone"), t("management"), ""].filter((name) => !name || !has(name));
    return [...made, ...fresh.map((name): Draft => ({ name, on: false, visibility: "open", done: false }))];
  });
  const { pending, error, run, next } = useNext("teamspaces", onNext);
  const change = (i: number, patch: Partial<Draft>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const wanted = rows.some((r) => r.on && !r.done && r.name.trim());
  const create = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      let failed = false;
      for (const [i, row] of rows.entries()) {
        if (!row.on || row.done || !row.name.trim()) continue;
        const r = await createTeamspace({ name: row.name, visibility: row.visibility });
        if (!r) return;
        if (r.ok) change(i, { done: true, error: undefined });
        else {
          failed = true;
          change(i, { error: r.error });
        }
      }
      if (!failed) await next();
    });
  };
  return (
    <StepFrame step="teamspaces" title={t("title")}>
      <form method="post" className="flex flex-col gap-4" onSubmit={create}>
        <ul className="flex flex-col gap-3">
          {rows.map((r, i) => (
            <li key={i} className="flex flex-col gap-2 rounded-md border border-line bg-canvas p-3">
              <div className="flex items-center gap-2">
                <input type="checkbox" className={checkClass} checked={r.on} disabled={r.done} aria-label={t("include", { name: r.name || t("new") })} onChange={(e) => change(i, { on: e.target.checked })} />
                <Input value={r.name} disabled={r.done} maxLength={60} aria-label={t("name")} aria-invalid={r.error ? true : undefined} placeholder={t("new")} onChange={(e) => change(i, { name: e.target.value, on: Boolean(e.target.value.trim()), error: undefined })} />
                {r.done ? <span className="shrink-0 text-xs text-ink-3">{t("created")}</span> : null}
              </div>
              {r.done ? null : (
                <Segmented fill label={t("visibility")} value={r.visibility} onChange={(visibility) => change(i, { visibility })} options={(["open", "closed", "private"] as const).map((v) => ({ value: v, label: t(`access.${v}`), title: t(`accessHelp.${v}`) }))} />
              )}
              <Alert>{r.error}</Alert>
            </li>
          ))}
        </ul>
        <Alert>{error}</Alert>
        <Actions onBack={onBack}>
          <Button type="submit" variant="primary" size="lg" loading={pending}>
            {wanted ? common("continue") : common("skip")}
          </Button>
        </Actions>
      </form>
    </StepFrame>
  );
}

function PeopleStep({ teamspaces, onNext, onBack }: { teamspaces: AfterClaimData["teamspaces"]; onBack: () => void } & Go) {
  const t = useTranslations("setup.people");
  const common = useTranslations("setup.common");
  const [text, setText] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [spaces, setSpaces] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<InviteRow[]>([]);
  const invite = useNext("people", onNext);
  const move = useAction();
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    invite.run(async () => {
      const r = await createInvitations({ text, role, teamspaceIds: spaces, message });
      if (!r) return;
      if (!r.ok) return invite.setError(r.error);
      // Links are shown once, so earlier batches stay on screen.
      setRows((all) => [...all, ...r.rows]);
      setText("");
    });
  };
  return (
    <StepFrame step="people" title={t("title")}>
      <form method="post" className="flex flex-col gap-4" onSubmit={send}>
        <Field
          label={
            <span className="inline-flex items-center gap-1">
              {t("emails")} <InfoTip text={t("emailsHelp")} />
            </span>
          }
        >
          {(p) => <Textarea {...p} value={text} onChange={(e) => setText(e.target.value)} autoCapitalize="none" spellCheck={false} />}
        </Field>
        <div className="flex flex-col gap-1.5">
          <span aria-hidden className="text-sm font-medium text-ink-2">
            {t("role")}
          </span>
          <Segmented fill label={t("role")} value={role} onChange={setRole} options={ORG_ROLES.map((value) => ({ value, label: t(`roles.${value}`) }))} />
        </div>
        {teamspaces.length ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1.5 text-sm font-medium text-ink-2">{t("teamspaces")}</legend>
            {teamspaces.map((s) => (
              <label key={s.id} className="flex min-h-7 items-center gap-2 text-sm text-ink">
                <input type="checkbox" className={checkClass} checked={spaces.includes(s.id)} onChange={(e) => setSpaces((all) => (e.target.checked ? [...all, s.id] : all.filter((id) => id !== s.id)))} />
                <span className="min-w-0 break-words">{s.name}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <Field label={t("message")}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />}</Field>
        <Alert>{invite.error ?? move.error}</Alert>
        <Button type="submit" size="lg" loading={invite.pending} disabled={!text.trim()}>
          {t("send")}
        </Button>
      </form>
      <ul aria-live="polite" className="flex flex-col divide-y divide-line-faint empty:hidden">
        {rows.map((r, i) => (
          <li key={i} className="flex flex-col gap-1.5 py-2 text-sm">
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 break-all text-ink">{r.email ?? r.input}</span>
              <span className={r.status === "invited" ? "text-success-ink" : "text-ink-3"}>{t(`status.${r.status}`)}</span>
            </div>
            {r.emailStatus === "failed" || r.emailStatus === "disabled" ? <p className="text-ink-3">{t(`mail.${r.emailStatus}`)}</p> : null}
            {r.note ? <p className="text-ink-3">{r.note}</p> : null}
            {r.link ? <InviteLink link={r.link} email={r.email ?? r.input} /> : null}
          </li>
        ))}
      </ul>
      <Actions onBack={onBack}>
        <Button
          variant="primary"
          size="lg"
          loading={move.pending}
          onClick={() =>
            move.run(async () => {
              const r = await saveSetupStep("people");
              if (!r) return;
              if (r.ok) onNext(r.step);
              else move.setError(r.error);
            })
          }
        >
          {rows.length ? common("continue") : common("skip")}
        </Button>
      </Actions>
    </StepFrame>
  );
}

function InviteLink({ link, email }: { link: string; email: string }) {
  const t = useTranslations("setup.people");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <Input readOnly value={link} aria-label={t("link", { email })} onFocus={(e) => e.target.select()} />
      {/* No clipboard on a plain-http address; the field above still selects the link. */}
      <Button onClick={() => navigator.clipboard?.writeText(link).then(() => setCopied(true), () => {})} className="max-[767px]:h-11">
        {copied ? t("copied") : t("copy")}
      </Button>
    </div>
  );
}

function FinishStep({ onBack }: { onBack: () => void }) {
  const t = useTranslations("setup.finish");
  const checks = useChecks();
  const { pending, error, setError, run } = useAction();
  const ready = checks.results ? canFinishSetup(checks.results) : false;
  return (
    <StepFrame step="finish" title={t("title")}>
      {checks.results && toFixLater(checks.results).length ? <h2 className="text-sm font-semibold text-ink">{t("later", { count: toFixLater(checks.results).length })}</h2> : null}
      <Checks checks={checks} />
      <Alert>{error}</Alert>
      <Actions onBack={onBack}>
        <Button
          variant="primary"
          size="lg"
          loading={pending}
          disabled={!ready}
          onClick={() =>
            run(async () => {
              const r = await completeSetup();
              if (r && !r.ok) return setError(r.error);
              // A full load: /setup is now a 404 and the app's layout has to start over.
              window.location.replace("/");
            })
          }
        >
          {t("finish")}
        </Button>
      </Actions>
    </StepFrame>
  );
}

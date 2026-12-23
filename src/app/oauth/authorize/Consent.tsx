"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { LogoMark } from "@/components/ui/Logo";
import { Switch } from "@/components/ui/Switch";
import { decideAction } from "./actions";

/** The refusals decideAction and beginConsent answer with: their sentences are public.connect.notice.<code>. */
const CODES = ["consent", "guest", "off", "inactive", "client"] as const;
type Code = (typeof CODES)[number];

/** The blocked states share the card with the consent form. */
export function Notice({ kind, signIn, next }: { kind: Code | "signin" | "bad"; signIn?: boolean; next?: string }) {
  const t = useTranslations("public.connect");
  return (
    <Card>
      <p role="status" className="text-center text-sm text-ink-2">{t(`notice.${kind}`)}</p>
      {signIn || kind === "signin" ? <Button asChild variant="primary" size="lg"><Link href={next ? `/login?next=${encodeURIComponent(next)}` : "/login"}>{t("signIn")}</Link></Button> : null}
      {kind === "off" ? (
        <a href="/" className="flex min-h-11 items-center justify-center text-sm text-ink-3 hover:text-ink">
          {t("goToApp")}
        </a>
      ) : null}
    </Card>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-sidebar px-4 py-12 text-ink">
      <div className="flex w-full max-w-[360px] flex-col items-center gap-6">
        <LogoMark size={40} />
        {children}
      </div>
    </main>
  );
}

export function Consent({ consentId, clientName, redirectHost, orgName, personName, allowWrite }: { consentId: string; clientName: string; redirectHost: string; orgName: string; personName: string; allowWrite: boolean }) {
  const t = useTranslations("public.connect");
  const [error, setError] = useState<Code | null>(null);
  const [pending, start] = useTransition();
  const submit = (approve: boolean) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget.form!);
    fd.set("approve", approve ? "1" : "0");
    start(async () => {
      const answer = (await decideAction(fd))?.error;
      setError(CODES.find((c) => c === answer) ?? null);
    });
  };
  return (
    <Card>
      <h1 className="text-center text-title font-semibold">
        {t.rich("wants", { name: clientName, b: (c) => <span className="break-words">{c}</span> })}
      </h1>
      <p className="flex flex-wrap items-center justify-center gap-2 text-sm">
        <span className="rounded-sm bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning-ink">{t("unverified")}</span>
        <span className="break-all font-medium">{redirectHost}</span>
      </p>
      <form className="flex w-full flex-col gap-5">
        <input type="hidden" name="consentId" value={consentId} />
        <ul className="flex flex-col divide-y divide-line rounded-md bg-surface text-sm">
          <li className="px-3 py-2.5">{t("read")}</li>
          {allowWrite ? (
            <li className="flex items-center justify-between gap-3 px-3 py-2.5">
              <label htmlFor="write">{t("write")}</label>
              <Switch id="write" name="write" defaultChecked={false} />
            </li>
          ) : null}
        </ul>
        <p className="text-center text-xs text-ink-3">{personName} · {orgName}</p>
        {error ? <p role="alert" className="text-center text-sm text-danger">{t(`notice.${error}`)}</p> : null}
        <div className="flex gap-2">
          <Button variant="secondary" size="lg" className="flex-1" disabled={pending} onClick={submit(false)}>{t("cancel")}</Button>
          <Button variant="primary" size="lg" className="flex-1" disabled={pending} onClick={submit(true)}>{t("allow")}</Button>
        </div>
      </form>
    </Card>
  );
}

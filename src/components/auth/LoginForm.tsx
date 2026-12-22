"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { requestEmailLink, signInWithLink } from "@/server/auth-actions";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconAtRisk, IconCheck } from "@/components/ui/icons";

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function LoginForm({ google, linkToken, initialError, next }: { next?: string | null; google: boolean; linkToken: string | null; initialError: string | null }) {
  const t = useTranslations("login");
  const [error, setError] = useState(initialError);
  const [sent, setSent] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const status = error ? (
    <p role="alert" className="flex items-start gap-2 text-sm text-danger-ink">
      <IconAtRisk size={16} className="mt-0.5 shrink-0" /> {error}
    </p>
  ) : sent ? (
    <p role="status" className="flex items-start gap-2 text-sm text-success-ink">
      <IconCheck size={16} className="mt-0.5 shrink-0" /> {sent}
    </p>
  ) : null;

  if (linkToken)
    return (
      <div className="flex w-full flex-col gap-4">
        <Button
          variant="primary"
          size="lg"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await signInWithLink(linkToken);
              if (r && !r.ok) setError(r.error);
            })
          }
        >
          {pending ? t("signingIn") : t("continueToPbs")}
        </Button>
        {status}
        <a href="/login" className="text-center text-sm text-ink-3 hover:text-ink">
          {t("differentAccount")}
        </a>
      </div>
    );

  return (
    <div className="flex w-full flex-col gap-5">
      {google ? (
        <>
          <Button asChild size="lg">
            {/* A plain link: the Google round trip is a full-page navigation, never a fetch. */}
            <a href={next ? `/api/auth/google?next=${encodeURIComponent(next)}` : "/api/auth/google"}>
              <GoogleMark /> {t("continueWithGoogle")}
            </a>
          </Button>
          <div className="flex items-center gap-3 text-xs text-ink-3">
            <span className="h-px flex-1 bg-line" /> {t("or")} <span className="h-px flex-1 bg-line" />
          </div>
        </>
      ) : null}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const email = String(new FormData(e.currentTarget).get("email") ?? "");
          setError(null);
          setSent(null);
          start(async () => {
            const r = await requestEmailLink(email);
            if (r.ok) setSent(r.message ?? t("checkYourEmail"));
            else setError(r.error);
          });
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-ink-3">{t("workEmail")}</span>
          <Input name="email" type="email" autoComplete="email" required placeholder={t("emailExample")} autoFocus={!google} className="min-[768px]:h-10" />
        </label>
        <Button type="submit" variant={google ? "secondary" : "primary"} size="lg" disabled={pending}>
          {pending ? t("sending") : t("continueWithEmail")}
        </Button>
      </form>
      {status}
      {!google ? <p className="text-center text-xs text-ink-3">{t("adminsGoogleHint")}</p> : null}
    </div>
  );
}

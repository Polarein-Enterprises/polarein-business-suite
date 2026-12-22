"use client";

/* 7.8 GP-3: what every wizard step shares: the heading that takes focus, one action at a time, errors and the check list. */
import { useTranslations } from "next-intl";
import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { IconAtRisk, IconCheck } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { SETUP_STEPS, type SetupStep } from "@/lib/setup/steps";
import { toFixLater, type SetupCheckResult } from "@/lib/setup/checks-types";

/** One server call at a time (a double click does nothing); a failed call leaves an announced error and the button to retry with. */
export function useAction() {
  const t = useTranslations("setup.common");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const run = (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    start(async () => {
      try {
        await action();
      } catch (e) {
        unstable_rethrow(e); // redirect() and notFound() from a server action
        setError(t("unreachable"));
      } finally {
        busy.current = false;
      }
    });
  };
  return { pending, error, setError, run };
}

export function Alert({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="flex items-start gap-2 text-sm text-danger-ink">
      <IconAtRisk size={16} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  ) : null;
}

export function StepFrame({ step, title, focus = true, children }: { step?: SetupStep; title: string; focus?: boolean; children: ReactNode }) {
  const t = useTranslations("setup.common");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  const at = step ? SETUP_STEPS.indexOf(step) + 1 : 0;
  return (
    <div className="flex w-full flex-col gap-5">
      <div className="flex flex-col items-center gap-1 text-center">
        {step ? <p className="num text-xs font-medium text-ink-3">{t("progress", { at, of: SETUP_STEPS.length })}</p> : null}
        <h1 ref={heading} tabIndex={-1} className="text-title font-semibold outline-none">
          {title}
        </h1>
      </div>
      {children}
    </div>
  );
}

/** `wizard`: a failed check that may wait reads "Fix later"; elsewhere it is simply failed. */
export function CheckList({ results, wizard = true }: { results: SetupCheckResult[]; wizard?: boolean }) {
  const t = useTranslations("setup.checks");
  const later = new Set(wizard ? toFixLater(results).map((r) => r.id) : []);
  return (
    <ul aria-label={t("label")} className="flex flex-col divide-y divide-line-faint rounded-md border border-line bg-canvas">
      {results.map((r) => (
        <li key={r.id} className="flex flex-col gap-1 px-3 py-2">
          <div className="flex items-center gap-2 text-sm">
            <span aria-hidden className={cx("grid size-4 shrink-0 place-items-center", r.status === "passed" ? "text-success-ink" : r.status === "failed" ? "text-danger-ink" : "text-ink-3")}>
              {r.status === "passed" ? <IconCheck size={15} /> : r.status === "failed" ? <IconAtRisk size={15} /> : "–"}
            </span>
            <span className="min-w-0 flex-1 font-medium text-ink">{t(`title.${r.id}`)}</span>
            <span className="shrink-0 text-xs text-ink-3">{later.has(r.id) ? t("fixLater") : t(`status.${r.status}`)}</span>
          </div>
          {r.fix ? <p className="pl-6 text-sm break-words text-ink-2">{r.fix}</p> : null}
        </li>
      ))}
    </ul>
  );
}

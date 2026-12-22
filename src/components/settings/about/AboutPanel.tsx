"use client";

/*
 * 7.8 GP-2, GP-11: version, counts and whether each part of the server works, in the setup wizard's check list. Refresh renders
 * the page again, which re-runs the checks.
 */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { CheckList } from "@/components/setup/parts";
import { Button } from "@/components/ui/Button";
import { IconRefresh } from "@/components/ui/icons";
import { formatDateTime, formatNumber, type UserLocale } from "@/lib/format";
import type { SetupCheckResult } from "@/lib/setup/checks-types";

export type AboutInfo = { version: string; people: number; teamspaces: number; checks: SetupCheckResult[] };

export function AboutPanel({ info, checkedAt, locale }: { info: AboutInfo; checkedAt: string; locale: UserLocale }) {
  const t = useTranslations("about");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [when, setWhen] = useState("");
  // After mount: without a chosen zone the browser's is used, which the server can't know.
  useEffect(() => setWhen(formatDateTime(checkedAt, locale, { locale: "en-IN", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })), [checkedAt, locale]);

  const facts = [
    [t("version"), info.version],
    [t("people"), formatNumber(info.people, locale, "en-IN")],
    [t("teamspaces"), formatNumber(info.teamspaces, locale, "en-IN")],
  ];

  return (
    <div className="flex flex-col gap-8">
      <dl className="grid grid-cols-3 gap-3 border-y border-line py-3">
        {facts.map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col">
            <dt className="text-xs font-medium text-ink-3">{label}</dt>
            <dd className="num break-words text-md font-semibold text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-labelledby="health" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="health" className="text-md font-semibold text-ink">
            {t("health")}
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="num text-xs text-ink-3">
              {pending ? t("checking") : when ? t("checkedAt", { when }) : ""}
            </p>
            <Button className="max-[767px]:h-11" icon={<IconRefresh size={14} />} loading={pending} disabled={pending} onClick={() => start(() => router.refresh())}>
              {t("refresh")}
            </Button>
          </div>
        </div>
        <div aria-busy={pending || undefined}>
          <CheckList results={info.checks} wizard={false} />
        </div>
      </section>
    </div>
  );
}

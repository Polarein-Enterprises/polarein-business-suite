"use client";

/* MT-19: ask a question across past meetings. The answer cites numbered sources that open the meeting at that moment. */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { clock } from "@/lib/meetings/transcript";
import { formatDate } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";
import { askMeetings } from "@/server/meeting-actions";
import type { AskResult } from "@/server/meetings/ask";

export function AskBox({ meetingId }: { meetingId?: string } = {}) {
  const t = useTranslations("meetings.ask");
  const loc = useUserLocale();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<AskResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || q.trim().length < 3) return;
    setBusy(true);
    setError(null);
    const r = await askMeetings({ question: q, meetingId });
    setBusy(false);
    if (r.ok) setRes(r.data);
    else (setRes(null), setError(r.error));
  };
  const sources = res && "sources" in res ? res.sources : [];
  return (
    <section aria-label={t("section")} className="flex flex-col gap-2">
      <form onSubmit={ask} className="flex items-center gap-2">
        <label className="min-w-0 flex-1">
          <span className="sr-only">{t("label")}</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} placeholder={t("placeholder")} title={t("example")} aria-label={t("input")} className={cx(fieldClass, "border-line-input h-11 px-3 text-base min-[768px]:h-9")} />
        </label>
        <Button type="submit" variant="secondary" disabled={busy || q.trim().length < 3}>{busy ? t("asking") : t("ask")}</Button>
      </form>
      <div aria-live="polite" className="flex flex-col gap-2">
        {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
        {res ? (
          <div className="flex max-w-[760px] flex-col gap-2 rounded-md bg-surface-sunken p-3">
            <p className="text-base text-ink">{res.status === "answer" ? res.answer : res.message}</p>
            {sources.length ? (
              <ol className="flex flex-col gap-1 text-sm">
                {sources.map((s) => (
                  <li key={s.n} className="flex gap-2">
                    <span className="num text-ink-3">{s.n}</span>
                    <Link href={s.segmentId ? `/meetings/${s.meetingId}?seg=${s.segmentId}` : `/meetings/${s.meetingId}`} className="min-w-0 text-ink-2 hover:text-ink hover:underline">
                      <span className="font-medium">{s.title}</span>
                      {s.atMs !== null ? <span className="num text-ink-3">{t("at", { time: clock(s.atMs) })}</span> : null}
                      <span className="block text-xs text-ink-3">{[t(`kind.${s.kind}`), formatDate(s.day, loc, { locale: "en-GB", timeZone: "UTC" }, { day: "numeric", month: "short", year: "numeric" }), s.kind === "action" && s.state ? t(`state.${s.state}`) : null, s.owner, s.due].filter(Boolean).join(" · ")}</span>
                      <span className="line-clamp-2 block text-ink-3">{s.text}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

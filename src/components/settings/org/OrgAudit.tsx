"use client";

/* Settings ▸ Organisation ▸ Audit log (docs/org-settings-spec.md §2.4): read-only, newest first. Server: listAudit. */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime, formatRelative } from "@/lib/format";
import Link from "next/link";
import { useState, useTransition } from "react";
import { listAudit, type AuditRow } from "@/server/security-actions";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { selectClass } from "./autosave";
import { AUDIT_LABELS, auditLabel } from "@/lib/audit-labels";

/** The action in the reader's language; a code this build doesn't know reads as words. */
function useActionLabel() {
  const t = useTranslations("labels.auditAction");
  return (a: string) => (a in AUDIT_LABELS ? t(a.replace(/\./g, "_")) : auditLabel(a));
}
const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";
/** The browser's own locale and zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions();

type Page = Awaited<ReturnType<typeof listAudit>>;

export function OrgAudit({ first, filters }: { first: Page; filters: { people: { id: string; name: string }[]; actions: string[] } }) {
  const t = useTranslations("settings.org_audit");
  const label = useActionLabel();
  const [rows, setRows] = useState(first.rows);
  const [next, setNext] = useState(first.next);
  const [actorId, setActorId] = useState("");
  const [action, setAction] = useState("");
  const [target, setTarget] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  type F = { actorId: string; action: string; target: string; from: string; to: string };
  const cur: F = { actorId, action, target, from, to };
  // Dates are local days: from the start of the first day to the start of the day after the last.
  const body = (f: F) => ({
    actorId: f.actorId || null,
    action: f.action || null,
    target: f.target.trim() || null,
    from: f.from ? new Date(`${f.from}T00:00:00`).toISOString() : null,
    to: f.to ? new Date(new Date(`${f.to}T00:00:00`).getTime() + 86_400_000).toISOString() : null,
  });
  const load = (f: F, cursor: Page["next"], append: boolean) =>
    start(async () => {
      try {
        const r = await listAudit({ ...body(f), cursor });
        setRows((old) => (append ? [...old, ...r.rows] : r.rows));
        setNext(r.next);
        setError(undefined);
      } catch {
        setError(t("couldntLoadLog"));
      }
    });
  const filter = (f: F) => {
    setActorId(f.actorId);
    setAction(f.action);
    setTarget(f.target);
    setFrom(f.from);
    setTo(f.to);
    load(f, null, false);
  };
  const filtered = Boolean(actorId || action || target || from || to);
  const csv = new URLSearchParams(Object.entries(body(cur)).flatMap(([k, v]) => (v ? [[k, v]] : []))).toString();

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-3">{t("changesToTheOrganisation")}</p>
      <div className="flex flex-wrap gap-2">
        <select aria-label={t("filterByPerson")} value={actorId} onChange={(e) => filter({ ...cur, actorId: e.target.value })} className={cx(selectClass, "w-auto")}>
          <option value="">{t("everyone")}</option>
          {filters.people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select aria-label={t("filterByAction")} value={action} onChange={(e) => filter({ ...cur, action: e.target.value })} className={cx(selectClass, "w-auto")}>
          <option value="">{t("allActions")}</option>
          {filters.actions.map((a) => (
            <option key={a} value={a}>
              {label(a)}
            </option>
          ))}
        </select>
        <input type="search" aria-label={t("filterByTarget")} placeholder={t("target")} maxLength={80} value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && filter(cur)} className={cx(selectClass, "w-40")} />
        <label className="flex items-center gap-1.5 text-sm text-ink-3">{t("from")} <input type="date" aria-label={t("fromDate")} value={from} max={to || undefined} onChange={(e) => filter({ ...cur, from: e.target.value })} className={cx(selectClass, "w-auto")} /></label>
        <label className="flex items-center gap-1.5 text-sm text-ink-3">{t("to")} <input type="date" aria-label={t("toDate")} value={to} min={from || undefined} onChange={(e) => filter({ ...cur, to: e.target.value })} className={cx(selectClass, "w-auto")} /></label>
        {filtered ? (
          <Button variant="ghost" size="sm" onClick={() => filter({ actorId: "", action: "", target: "", from: "", to: "" })}>
            {t("clearFilters")}
          </Button>
        ) : null}
        <a href={`/api/organisation/audit/export${csv ? `?${csv}` : ""}`} download className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-sm text-ink hover:bg-hover md:min-h-8">
          {t("downloadCsv")}
        </a>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm max-[767px]:block max-[767px]:min-w-0" aria-busy={pending || undefined}>
            <thead className="max-[767px]:hidden">
              <tr className="border-b border-line">
                <th scope="col" className={cx(th, "w-32")}>{t("when")}</th>
                <th scope="col" className={cx(th, "w-40")}>{t("who")}</th>
                <th scope="col" className={th}>{t("action")}</th>
                <th scope="col" className={th}>{t("detail")}</th>
              </tr>
            </thead>
            <tbody className="max-[767px]:block">
              {rows.map((r) => (
                <Row key={r.id} r={r} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="py-8 text-center text-sm text-ink-3">{filtered ? t("nothingMatches") : t("nothingRecorded")}</p>
      )}
      {next ? (
        <div>
          <Button size="sm" className="max-[767px]:h-11" disabled={pending} onClick={() => load(cur, next, true)}>
            {pending ? t("loading") : t("loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Row({ r }: { r: AuditRow }) {
  const t = useTranslations("settings.org_audit");
  const label = useActionLabel();
  const loc = useUserLocale();
  const detail = Object.keys(r.detail).length ? JSON.stringify(r.detail, null, 2) : null;
  return (
    <tr className="border-b border-line-faint align-top max-[767px]:block max-[767px]:py-2">
      <td className="px-2 py-2 whitespace-nowrap text-ink-2 max-[767px]:block max-[767px]:py-0.5 max-[767px]:text-xs">
        <time dateTime={r.at} title={formatDateTime(r.at, loc, here(), { dateStyle: "medium", timeStyle: "medium" })} suppressHydrationWarning>
          {formatRelative(r.at, loc, Date.now())}
        </time>
      </td>
      <td className="truncate px-2 py-2 text-ink max-[767px]:block max-[767px]:py-0.5">{r.actor ?? <span className="text-ink-3">{r.action === "visitor.comment" || r.action === "form.submit" ? t("visitor") : t("someone")}</span>}</td>
      <td className="px-2 py-2 text-ink max-[767px]:block max-[767px]:py-0.5">
        {label(r.action)}
        {r.page ? (
          <>
            {" · "}
            <Link href={`/p/${r.page.id}`} className="text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
              {r.page.title}
            </Link>
          </>
        ) : r.targetLabel ? (
          <> · <span className="text-ink-2">{r.targetLabel}</span></>
        ) : null}
      </td>
      <td className="px-2 py-2 max-[767px]:block max-[767px]:py-0.5">
        {detail ? (
          <details>
            <summary className="cursor-pointer text-ink-3 hover:text-ink">{t("show")}</summary>
            <pre className="mt-1 max-w-md overflow-x-auto rounded-sm bg-hover p-2 font-mono text-xs whitespace-pre-wrap break-all text-ink-2">{detail}</pre>
          </details>
        ) : (
          <span className="text-ink-3">–</span>
        )}
      </td>
    </tr>
  );
}

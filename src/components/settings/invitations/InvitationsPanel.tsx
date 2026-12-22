"use client";

/*
 * 7.8 GP-6/GP-7: the invitations list with its filters and row actions. Loaded from the browser: listInvitations is a
 * server action (it revalidates), so it can't be called while the page renders.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import { IconPlus } from "@/components/ui/icons";
import { formatDate, type UserLocale } from "@/lib/format";
import type { InvitationStatus } from "@/lib/invitations/state";
import type { OrgRole } from "@/lib/org";
import { copyInvitationLink, listInvitations, resendInvitation, revokeInvitation, type InvitationListRow } from "@/server/general/invitation-actions";
import type { InviteOptions } from "@/server/org";
import { EditDialog, InviteDialog, touch, type Prefill } from "./InviteDialogs";
import { LinkField, copyText } from "./LinkField";
import { matches, rowActions, type RowAction } from "./rules";

const FILTERS = ["pending", "accepted", "expired", "revoked", "all"] as const;
const PAGE = 100;
const STATE_TONE: Record<InvitationStatus, string> = { pending: "text-ink-2", accepted: "text-success-ink", expired: "text-warning-ink", revoked: "text-ink-3" };
/* Columns when the panel itself is wide enough; stacked with visible labels below that. */
const grid = "@min-[640px]:grid @min-[640px]:grid-cols-[minmax(0,2fr)_minmax(0,.8fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,.9fr)_minmax(0,1fr)] @min-[640px]:gap-3";

function Cell({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cx("flex min-w-0 items-baseline gap-2", className)}>
      <span className="w-24 shrink-0 text-xs text-ink-3 @min-[640px]:sr-only">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

type Notice = { text: string; link?: string; email: string };

export function InvitationsPanel({ meRole, options, presetTeamspaceIds, emailOn, locale }: { meRole: OrgRole; options: InviteOptions; presetTeamspaceIds: string[]; emailOn: boolean; locale: UserLocale }) {
  const t = useTranslations("invitations");
  const [rows, setRows] = useState<InvitationListRow[]>();
  const [loadError, setLoadError] = useState<string>();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("pending");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [inviting, setInviting] = useState<{ prefill?: Prefill }>();
  const [editing, setEditing] = useState<InvitationListRow>();
  const [cancelling, setCancelling] = useState<InvitationListRow>();
  const [notice, setNotice] = useState<Notice>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    try {
      const r = await listInvitations("all");
      // One paste gives many rows the same creation time, so ties go by address: rows don't jump after an edit.
      if (r.ok) setRows(r.rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.email.localeCompare(b.email)));
      setLoadError(r.ok ? undefined : r.error);
    } catch {
      setLoadError("failed");
    }
  }, []);
  // Once, and nothing the page passes down: listInvitations refreshes the route, so a changing dependency would loop.
  useEffect(() => void load(), [load]);

  const act = (fn: () => Promise<void>) => {
    if (pending) return;
    start(async () => {
      setError(undefined);
      setNotice(undefined);
      try {
        await fn();
        await load();
      } catch {
        setError(t("list.actionFailed"));
      }
    });
  };

  const run: Record<RowAction, (row: InvitationListRow) => void> = {
    edit: setEditing,
    cancel: setCancelling,
    again: (row) => setInviting({ prefill: { email: row.email, role: row.role, teamspaceIds: row.teamspaces.map((s) => s.id), message: row.message } }),
    resend: (row) =>
      act(async () => {
        const r = await resendInvitation(row.id);
        if (!r.ok) return setError(r.error);
        setNotice(r.emailStatus === "sent" ? { email: row.email, text: t("notice.resent", { email: row.email }) } : { email: row.email, text: r.emailStatus === "failed" ? t("emailFailed") : t("emailOff"), link: r.link });
      }),
    copy: (row) =>
      act(async () => {
        const r = await copyInvitationLink(row.id);
        if (!r.ok) return setError(r.error);
        setNotice({ email: row.email, text: (await copyText(r.link)) ? t("notice.copied") : t("notice.newLink"), link: r.link });
      }),
  };

  const count = (f: (typeof FILTERS)[number]) => (f === "all" ? rows?.length : rows?.filter((r) => r.state === f).length);
  const shown = rows?.filter((r) => (filter === "all" || r.state === filter) && matches(r, query)) ?? [];
  const date = (iso: string) => formatDate(iso, locale, { locale: "en-IN", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });

  return (
    <div className="@container flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={query} onChange={(e) => (setQuery(e.target.value), setLimit(PAGE))} placeholder={t("list.search")} aria-label={t("list.search")} className="min-w-0 flex-1 @min-[640px]:max-w-64" />
        {options.canInvite ? (
          <Button variant="primary" icon={<IconPlus size={14} />} className={cx(touch, "ml-auto")} onClick={() => setInviting({})}>
            {t("list.invite")}
          </Button>
        ) : null}
      </div>
      <div role="group" aria-label={t("list.filter")} className="flex flex-wrap gap-1">
        {FILTERS.map((f) => (
          <Button key={f} variant="ghost" aria-pressed={filter === f} className={touch} onClick={() => (setFilter(f), setLimit(PAGE))}>
            {t(`filter.${f}`)}
            {rows ? <span className="num font-normal text-ink-3">{count(f)}</span> : null}
          </Button>
        ))}
      </div>
      {emailOn ? null : <p className="text-sm text-warning-ink">{t("emailOff")}</p>}

      <div role="status" className="flex flex-col gap-2 empty:hidden">
        {notice ? (
          <>
            <p className="text-sm text-ink-2">{notice.text}</p>
            {notice.link ? <LinkField key={notice.link} link={notice.link} label={t("link.for", { email: notice.email })} /> : null}
          </>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-t border-line py-4 text-sm text-danger-ink">
          {loadError === "failed" ? t("list.loadFailed") : loadError}
          <Button className={touch} onClick={() => void load()}>
            {t("list.retry")}
          </Button>
        </div>
      ) : !rows ? (
        <SkeletonGroup label={t("list.loading")} className="flex flex-col gap-2 border-t border-line pt-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </SkeletonGroup>
      ) : !shown.length ? (
        <p className="border-t border-line py-6 text-sm text-ink-3">{query.trim() ? t("list.noMatch", { query: query.trim() }) : t(`empty.${filter}`)}</p>
      ) : (
        <div aria-busy={pending || undefined}>
          <div aria-hidden className={cx("hidden border-b border-line pb-1.5 text-xs font-medium text-ink-3", grid)}>
            <span>{t("column.email")}</span>
            <span>{t("column.role")}</span>
            <span>{t("column.teamspaces")}</span>
            <span>{t("column.invitedBy")}</span>
            <span>{t("column.state")}</span>
            <span>{t("column.expiry")}</span>
          </div>
          <ul aria-label={t("list.label")} className="border-t border-line @min-[640px]:border-t-0">
            {shown.slice(0, limit).map((row) => (
              <li key={row.id} className="flex flex-col gap-1 border-b border-line-faint py-3 text-sm text-ink-2">
                <div className={cx("flex flex-col gap-1", grid)}>
                  <div className="flex min-w-0 flex-col">
                    {row.name ? <span className="truncate font-medium text-ink">{row.name}</span> : null}
                    <span className={cx("break-all", row.name ? "text-xs text-ink-3" : "font-medium text-ink")}>{row.email}</span>
                  </div>
                  <Cell label={t("column.role")}>{t(`role.${row.role}`)}</Cell>
                  <Cell label={t("column.teamspaces")}>{row.teamspaces.map((s) => s.name).join(", ") || "—"}</Cell>
                  <Cell label={t("column.invitedBy")}>{row.invitedBy ?? t("list.formerMember")}</Cell>
                  <Cell label={t("column.state")} className={STATE_TONE[row.state]}>
                    {t(`state.${row.state}`)}
                    {row.state === "pending" && row.emailStatus !== "sent" ? <span className="block text-xs text-warning-ink">{row.emailStatus === "failed" ? t("list.emailFailed") : t("list.notEmailed")}</span> : null}
                  </Cell>
                  <Cell label={t("column.expiry")}>{row.state === "pending" || row.state === "expired" ? date(row.expiresAt) : "—"}</Cell>
                </div>
                {rowActions(row, meRole).length ? (
                  <div className="-ml-3 flex flex-wrap gap-1">
                    {rowActions(row, meRole).map((a) => {
                      const button = (
                        <Button
                          key={a}
                          variant="ghost"
                          className={cx(touch, a === "cancel" && "text-danger-ink! hover:text-danger-ink!")}
                          // "again" needs the right to invite; the rest are the row's own.
                          disabled={pending || (a === "again" && !options.canInvite)}
                          aria-label={t(`actionFor.${a}`, { email: row.email })}
                          onClick={() => run[a](row)}
                        >
                          {t(`action.${a}`)}
                        </Button>
                      );
                      return a === "copy" ? (
                        <Tooltip key={a} content={t("action.copyHint")}>
                          {button}
                        </Tooltip>
                      ) : (
                        button
                      );
                    })}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          {shown.length > limit ? (
            <Button variant="ghost" className={cx(touch, "mt-2")} onClick={() => setLimit(limit + PAGE)}>
              {t("list.more", { count: shown.length - limit })}
            </Button>
          ) : null}
        </div>
      )}

      {inviting ? <InviteDialog options={options} preset={presetTeamspaceIds} prefill={inviting.prefill} emailOn={emailOn} onClose={() => setInviting(undefined)} onDone={() => void load()} /> : null}
      {editing ? <EditDialog row={editing} options={options} meRole={meRole} onClose={() => setEditing(undefined)} onDone={() => void load()} /> : null}
      {cancelling ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setCancelling(undefined)}
          title={t("cancel.title", { email: cancelling.email })}
          footer={
            <>
              <Button variant="ghost" className={touch} onClick={() => setCancelling(undefined)}>
                {t("cancel.keep")}
              </Button>
              <Button
                variant="danger"
                className={touch}
                disabled={pending}
                onClick={() =>
                  act(async () => {
                    const r = await revokeInvitation(cancelling.id);
                    setCancelling(undefined);
                    if (!r.ok) return setError(r.error);
                    setNotice({ email: cancelling.email, text: t("notice.cancelled", { email: cancelling.email }) });
                  })
                }
              >
                {t("cancel.confirm")}
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}

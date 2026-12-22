"use client";

/*
 * 7.8 GP-4: ask for the full export, watch it being made, download it once. Loaded from the browser so the list can refresh
 * by itself while one is queued or running. The one-time token is only ever a POST field, never part of an address.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { formatDateTime, type UserLocale } from "@/lib/format";
import { createExportDownload, listWorkspaceExports, requestWorkspaceExport, type WorkspaceExport } from "@/server/export-actions";
import { canDownload, isBusy, sizeText, stateOf } from "./rules";

const POLL_MS = 3000;
const touch = "max-[767px]:h-11";
const TONE: Record<string, string> = { ready: "text-success-ink", failed: "text-danger-ink", queued: "text-ink-2", running: "text-ink-2" };
/* Columns when the panel itself is wide enough; stacked with visible labels below that. */
const grid = "@min-[640px]:grid @min-[640px]:grid-cols-[minmax(0,1.4fr)_minmax(0,.7fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.4fr)] @min-[640px]:gap-3";

function Cell({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cx("flex min-w-0 items-baseline gap-2", className)}>
      <span className="w-24 shrink-0 text-xs text-ink-3 @min-[640px]:sr-only">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

const Problem = ({ children }: { children: React.ReactNode }) =>
  children ? (
    <p role="alert" className="text-sm text-danger-ink">
      {children}
    </p>
  ) : null;

export function DataPanel({ orgName, locale }: { orgName: string; locale: UserLocale }) {
  const t = useTranslations("data");
  const [rows, setRows] = useState<WorkspaceExport[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const [downloading, setDownloading] = useState<WorkspaceExport>();
  const [sent, setSent] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listWorkspaceExports());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);
  const busy = isBusy(rows ?? []);
  // A download just sent stays "ready" until the server has taken it.
  const watching = busy || Boolean(rows?.some((r) => r.status === "ready" && sent.includes(r.id)));
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [watching, load]);

  const open = () => (setTyped(""), setError(undefined), setAsking(true));
  const matches = typed.trim() === orgName.trim();

  const act = (fn: () => Promise<void>) => {
    if (pending) return;
    start(async () => {
      setError(undefined);
      try {
        await fn();
      } catch {
        setError(t("actionFailed"));
      }
    });
  };
  const request = () =>
    act(async () => {
      const r = await requestWorkspaceExport(typed);
      if (!r.ok) return setError(r.error);
      setAsking(false);
      await load();
    });
  const download = (row: WorkspaceExport) =>
    act(async () => {
      const r = await createExportDownload(row.id);
      setDownloading(undefined);
      if (!r.ok) {
        setError(r.error);
        return load();
      }
      form.current!.action = r.url;
      tokenField.current!.value = r.token;
      form.current!.submit();
      tokenField.current!.value = "";
      setSent((s) => [...s, row.id]);
    });

  const now = Date.now();
  const when = (iso: string) => formatDateTime(iso, locale, { locale: "en-IN", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const newest = rows?.[0];

  return (
    <div className="@container flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-md font-semibold text-ink">{t("title")}</h2>
        <Button variant="primary" className={touch} disabled={!rows || busy} onClick={open}>
          {t("export")}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {newest ? t("announce", { status: t(`state.${stateOf(newest, now)}`) }) : ""}
      </p>
      {asking || downloading ? null : <Problem>{error}</Problem>}

      {loadFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger-ink">
          {t("loadFailed")}
          <Button className={touch} onClick={() => void load()}>
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {!rows ? (
        loadFailed ? null : (
          <SkeletonGroup label={t("loading")} className="flex flex-col gap-2 border-t border-line pt-3">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </SkeletonGroup>
        )
      ) : !rows.length ? (
        <p className="border-t border-line py-6 text-sm text-ink-3">{t("empty")}</p>
      ) : (
        <div>
          <div aria-hidden className={cx("hidden border-b border-line pb-1.5 text-xs font-medium text-ink-3", grid)}>
            <span>{t("column.status")}</span>
            <span>{t("column.size")}</span>
            <span>{t("column.by")}</span>
            <span>{t("column.asked")}</span>
            <span>{t("column.expires")}</span>
          </div>
          <ul aria-label={t("title")} className="border-t border-line @min-[640px]:border-t-0">
            {rows.map((r) => {
              const state = stateOf(r, now);
              return (
                <li key={r.id} className="flex flex-col gap-1.5 border-b border-line-faint py-3 text-sm text-ink-2">
                  <div className={cx("flex flex-col gap-1", grid)}>
                    <Cell label={t("column.status")} className={cx("font-medium", TONE[state] ?? "text-ink-3")}>
                      {t(`state.${state}`)}
                    </Cell>
                    <Cell label={t("column.size")}>{r.bytes === null ? "—" : sizeText(r.bytes)}</Cell>
                    <Cell label={t("column.by")}>{r.by ?? t("formerMember")}</Cell>
                    <Cell label={t("column.asked")}>{when(r.createdAt)}</Cell>
                    <Cell label={t("column.expires")}>{state === "ready" && r.expiresAt ? when(r.expiresAt) : "—"}</Cell>
                  </div>
                  {state === "failed" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 break-words text-danger-ink">{r.error}</p>
                      <Button className={touch} disabled={busy} onClick={open}>
                        {t("tryAgain")}
                      </Button>
                    </div>
                  ) : null}
                  {canDownload(r, now) && !sent.includes(r.id) ? (
                    <div>
                      <Button className={touch} disabled={pending} onClick={() => (setError(undefined), setDownloading(r))}>
                        {t("download")}
                      </Button>
                    </div>
                  ) : null}
                  {state === "ready" && !r.mine ? <p className="text-ink-3">{t("onlyAsker")}</p> : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <form ref={form} method="post" hidden>
        <input ref={tokenField} type="hidden" name="token" />
      </form>

      {asking ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setAsking(false)}
          title={t("ask.title")}
          description={t("ask.warning")}
          footer={
            <>
              <Button variant="ghost" className={touch} onClick={() => setAsking(false)}>
                {t("cancel")}
              </Button>
              <Button variant="primary" className={touch} disabled={!matches || pending} loading={pending} onClick={request}>
                {t("ask.confirm")}
              </Button>
            </>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (matches) request();
            }}
            className="flex flex-col gap-3"
          >
            <Field label={t.rich("ask.type", { name: orgName, b: (c) => <strong className="font-semibold text-ink">{c}</strong> })}>
              {(p) => <Input {...p} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />}
            </Field>
          </form>
          <Problem>{error}</Problem>
        </Dialog>
      ) : null}
      {downloading ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDownloading(undefined)}
          title={t("once.title")}
          description={t("once.warning")}
          footer={
            <>
              <Button variant="ghost" className={touch} onClick={() => setDownloading(undefined)}>
                {t("cancel")}
              </Button>
              <Button variant="primary" className={touch} disabled={pending} loading={pending} onClick={() => download(downloading)}>
                {t("download")}
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}

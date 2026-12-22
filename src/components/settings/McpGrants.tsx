"use client";

/*
 * 7.7 SN-12 (phase 10c): the apps that are connected to PBS through the Claude connector. A person sees their own; an owner or
 * admin passes `everyone` and sees all of them with the person's name. Disconnect asks once, in place. No tokens ever reach here.
 * Server: src/server/mcp-grant-actions.ts. Mounted by phase 11b.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { disconnectMcpGrant } from "@/server/mcp-grant-actions";

export type McpGrantItem = { id: string; userName: string; clientName: string; scopes: ("read" | "write")[]; lastUsedAt: Date | string | null; createdAt: Date | string };
export type McpGrantsProps = { grants: McpGrantItem[]; /** Owner or admin view: show whose connection it is. */ everyone?: boolean };

/** The browser's own locale and zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions();

function Row({ g, everyone, onError }: { g: McpGrantItem; everyone: boolean; onError: (m: string) => void }) {
  const t = useTranslations("settings.mcp");
  const loc = useUserLocale();
  const day = (d: Date | string) => formatDate(d, loc, here(), { day: "numeric", month: "short", year: "numeric" });
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, start] = useTransition();
  const write = g.scopes.includes("write");
  const go = () =>
    start(async () => {
      const r = await disconnectMcpGrant(g.id);
      if (!r.ok) onError(r.error);
      setAsking(false);
      router.refresh();
    });
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
      <ServiceLogo id="claude" size={24} decorative />
      <div className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="truncate text-sm font-medium text-ink">{g.clientName}</span>
        <span suppressHydrationWarning className="text-xs text-ink-3">
          {everyone && `${g.userName} · `}{t("connectedOn", { date: day(g.createdAt) })} · {g.lastUsedAt ? t("usedOn", { date: day(g.lastUsedAt) }) : t("notUsedYet")}
        </span>
      </div>
      <Tooltip content={write ? t("canReadAndMake") : t("canOnlyRead")}>
        <span className={cx("inline-flex h-5 items-center rounded-full px-2 text-xs font-medium", write ? "bg-active text-ink" : "text-ink-3")}>{write ? t("readAndChanges") : t("read")}</span>
      </Tooltip>
      {asking ? (
        <span role="group" aria-label={t("confirmDisconnect", { name: g.clientName })} className="inline-flex flex-wrap items-center gap-2 text-sm text-ink-2">
          {t("disconnect")}
          <Button className="max-[767px]:h-11" size="sm" variant="danger" disabled={busy} onClick={go} autoFocus>
            {t("disconnect2")}
          </Button>
          <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(false)}>
            {t("cancel")}
          </Button>
        </span>
      ) : (
        <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(true)}>
          {t("disconnect2")}
        </Button>
      )}
    </li>
  );
}

export function McpGrants({ grants, everyone = false }: McpGrantsProps) {
  const t = useTranslations("settings.mcp");
  const [err, setErr] = useState<string | null>(null);
  return (
    <section aria-label={everyone ? t("everyonesConnections") : t("myConnections")} className="flex flex-col gap-2">
      <p role="status" aria-live="polite" className={cx("text-sm text-danger-ink", !err && "sr-only")}>
        {err}
      </p>
      {grants.length ? (
        <ul className="divide-y divide-line border-y border-line">
          {grants.map((g) => (
            <Row key={g.id} g={g} everyone={everyone} onError={setErr} />
          ))}
        </ul>
      ) : (
        <p className="py-3 text-sm text-ink-3">{t("noConnectionsYet")}</p>
      )}
    </section>
  );
}

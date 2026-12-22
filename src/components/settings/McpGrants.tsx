"use client";

/*
 * 7.7 SN-12 (phase 10c): the apps that are connected to PBS through the Claude connector. A person sees their own; an owner or
 * admin passes `everyone` and sees all of them with the person's name. Disconnect asks once, in place. No tokens ever reach here.
 * Server: src/server/mcp-grant-actions.ts. Mounted by phase 11b.
 */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { disconnectMcpGrant } from "@/server/mcp-grant-actions";

export type McpGrantItem = { id: string; userName: string; clientName: string; scopes: ("read" | "write")[]; lastUsedAt: Date | string | null; createdAt: Date | string };
export type McpGrantsProps = { grants: McpGrantItem[]; /** Owner or admin view: show whose connection it is. */ everyone?: boolean };

const day = (d: Date | string) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function Row({ g, everyone, onError }: { g: McpGrantItem; everyone: boolean; onError: (m: string) => void }) {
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
          {everyone && `${g.userName} · `}Connected {day(g.createdAt)} · {g.lastUsedAt ? `Used ${day(g.lastUsedAt)}` : "Not used yet"}
        </span>
      </div>
      <Tooltip content={write ? "Can read and make changes" : "Can only read"}>
        <span className={cx("inline-flex h-5 items-center rounded-full px-2 text-xs font-medium", write ? "bg-active text-ink" : "text-ink-3")}>{write ? "Read and changes" : "Read"}</span>
      </Tooltip>
      {asking ? (
        <span role="group" aria-label={`Confirm disconnect ${g.clientName}`} className="inline-flex flex-wrap items-center gap-2 text-sm text-ink-2">
          Disconnect?
          <Button className="max-[767px]:h-11" size="sm" variant="danger" disabled={busy} onClick={go} autoFocus>
            Disconnect
          </Button>
          <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </span>
      ) : (
        <Button className="max-[767px]:h-11" size="sm" variant="ghost" onClick={() => setAsking(true)}>
          Disconnect
        </Button>
      )}
    </li>
  );
}

export function McpGrants({ grants, everyone = false }: McpGrantsProps) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <section aria-label={everyone ? "Everyone's Claude connections" : "My Claude connections"} className="flex flex-col gap-2">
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
        <p className="py-3 text-sm text-ink-3">No connections yet.</p>
      )}
    </section>
  );
}

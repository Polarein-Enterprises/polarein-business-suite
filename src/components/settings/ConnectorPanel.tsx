"use client";

/*
 * 7.7 SN-12 (phase 10c): Settings ▸ the Claude connector. Admins get the two switches, the address, Test connection and the
 * setup steps, then everyone's connections. Members get their own connections only. Server: src/server/mcp-grant-actions.ts.
 */
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { setConnectorSwitch, type ConnectorState } from "@/server/mcp-grant-actions";
import { McpGrants, type McpGrantItem } from "./McpGrants";

export type ConnectorPanelProps = {
  /** Owner or admin: shows the controls. Members see the list only. */
  isAdmin: boolean;
  /** Required for admins (`getConnectorState`). */
  state?: ConnectorState;
  /** Mine for members, everyone's for admins (`listMcpGrants`). */
  grants: McpGrantItem[];
};

const STEPS: { id: string; label: string; steps: (a: string) => string[] }[] = [
  { id: "web", label: "claude.ai", steps: () => ["Settings ▸ Connectors ▸ Add custom connector.", "Paste the address above.", "Connect, then approve in PBS."] },
  { id: "desktop", label: "Claude Desktop", steps: () => ["Settings ▸ Connectors ▸ Add custom connector.", "Paste the address above.", "Connect, then approve in PBS."] },
  { id: "code", label: "Claude Code", steps: (a) => [`claude mcp add --transport http pbs ${a}`, "Run /mcp, pick pbs, then approve in PBS."] },
];

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Tooltip content="Copy address">
      <Button
        className="max-[767px]:h-11"
        size="sm"
        variant="secondary"
        aria-label="Copy address"
        onClick={() => {
          void navigator.clipboard?.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? "Copied" : "Copy"}
      </Button>
    </Tooltip>
  );
}

function Row({ title, tip, children }: { title: string; tip: string; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2">
      <Tooltip content={tip}>
        <span className="text-sm font-medium text-ink">{title}</span>
      </Tooltip>
      {children}
    </label>
  );
}

export function ConnectorPanel({ isAdmin, state: initial, grants }: ConnectorPanelProps) {
  const [st, setSt] = useState<ConnectorState | undefined>(initial);
  const [note, setNote] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();

  if (!isAdmin || !st)
    return (
      <section aria-labelledby="mcp-h" className="flex max-w-3xl flex-col gap-3">
        <h2 id="mcp-h" className="sr-only">Claude connector</h2>
        <McpGrants grants={grants} />
      </section>
    );

  const flip = (k: "mcpEnabled" | "mcpAllowWrite", v: boolean) =>
    start(async () => {
      const r = await setConnectorSwitch({ [k]: v });
      if (r.ok) {
        setSt(r.state);
        setNote(null);
      } else setNote(r.error);
    });

  const runTest = () =>
    start(async () => {
      try {
        const r = await fetch("/.well-known/oauth-authorization-server", { cache: "no-store" });
        const j = r.ok ? ((await r.json()) as { issuer?: string }) : null;
        setTest(j?.issuer ? { ok: true, text: "Reachable" } : { ok: false, text: `Not reachable (${r.status})` });
      } catch {
        setTest({ ok: false, text: "Not reachable" });
      }
    });

  return (
    <section aria-labelledby="mcp-h" className="flex max-w-3xl flex-col gap-6">
      <div className="flex items-center gap-3">
        <ServiceLogo id="claude" size={28} />
        <h2 id="mcp-h" className="text-base font-semibold text-ink">
          Claude connector
        </h2>
      </div>
      <p role="status" aria-live="polite" className={cx("text-sm text-danger-ink", !note && "sr-only")}>
        {note}
      </p>

      <div className="divide-y divide-line border-y border-line">
        <Row title="Connector on" tip="When off, every connection stops working and new ones are refused">
          <Switch checked={st.mcpEnabled} disabled={busy} onChange={(e) => flip("mcpEnabled", e.target.checked)} />
        </Row>
        <Row title="Allow changes" tip="When off, Claude can only read, even for connections that asked to make changes">
          <Switch checked={st.mcpAllowWrite} disabled={busy} onChange={(e) => flip("mcpAllowWrite", e.target.checked)} />
        </Row>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <code aria-label="Connector address" className="min-w-0 flex-1 basis-64 truncate rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink select-all">
            {st.address ?? "Set APP_URL to get an address"}
          </code>
          {st.address && <Copy text={st.address} />}
          <Button className="max-[767px]:h-11" size="sm" variant="secondary" disabled={busy} onClick={runTest}>
            Test connection
          </Button>
        </div>
        <p role="status" aria-live="polite" className={cx("min-h-5 text-sm", test?.ok ? "text-ink-2" : "text-danger-ink")}>
          {test?.text}
        </p>
      </div>

      <ol className="flex flex-col gap-4" aria-label="Setup">
        {STEPS.map((s) => (
          <li key={s.id} className="flex flex-col gap-1.5">
            <span className="flex items-center gap-2 text-sm font-medium text-ink">
              <ServiceLogo id="claude" size={20} decorative />
              {s.label}
            </span>
            <ol className="flex list-decimal flex-col gap-1 pl-12 text-sm text-ink-2 marker:text-ink-3">
              {s.steps(st.address ?? "<address>").map((t) => (
                <li key={t} className="min-w-0 break-words">
                  {t.startsWith("claude ") ? <code className="font-mono text-xs break-all">{t}</code> : t}
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>

      <McpGrants grants={grants} everyone />
    </section>
  );
}

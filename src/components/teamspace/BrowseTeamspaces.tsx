"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { Textarea } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconUsers } from "@/components/ui/icons";
import { joinTeamspace, requestTeamspaceAccess } from "@/server/teamspace-join-actions";

type Row = { id: string; name: string; iconEmoji: string | null; iconUrl: string | null; description: string | null; visibility: "open" | "closed"; members: number; asked: boolean };

/** One row per teamspace: Join (open) or Ask (closed, with an optional note). The state of "asked" is kept here until the page reloads. */
export function BrowseTeamspaces({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const t = useTranslations("workspace.teamspace.browse");
  const th = useTranslations("workspace.home");
  const [pending, start] = useTransition();
  const [asked, setAsked] = useState<Set<string>>(() => new Set(rows.filter((r) => r.asked).map((r) => r.id)));
  const [asking, setAsking] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [gone, setGone] = useState<Set<string>>(new Set());

  const join = (r: Row) =>
    start(async () => {
      setError(null);
      const res = await joinTeamspace(r.id);
      if (!res.ok) return setError({ id: r.id, text: res.error });
      setGone((g) => new Set(g).add(r.id));
      router.push(`/t/${r.id}`);
    });
  const ask = (r: Row) =>
    start(async () => {
      setError(null);
      const res = await requestTeamspaceAccess(r.id, note);
      if (!res.ok) return setError({ id: r.id, text: res.error });
      setAsked((a) => new Set(a).add(r.id));
      setAsking(null);
      setNote("");
    });

  const list = rows.filter((r) => !gone.has(r.id));
  if (!list.length) return <p className="text-base text-ink-3">{t("none")}</p>;
  return (
    <ul className="flex flex-col divide-y divide-line">
      {list.map((r) => (
        <li key={r.id} className="flex flex-col gap-2 py-3">
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-md bg-hover">
              <TeamspaceIcon emoji={r.iconEmoji} url={r.iconUrl} size={20} fallback={<span className="text-md font-semibold text-ink-2">{r.name.trim().charAt(0)}</span>} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-base font-medium text-ink">{r.name}</span>
              {r.description ? <span className="line-clamp-1 text-sm text-ink-3">{r.description}</span> : null}
            </span>
            <Tooltip content={th("members", { count: r.members })}>
              <span className="num inline-flex items-center gap-1 text-sm text-ink-3">
                <IconUsers size={14} />
                {r.members}
              </span>
            </Tooltip>
            {r.visibility === "open" ? (
              <Button size="sm" variant="secondary" className="pointer-coarse:h-11" disabled={pending} onClick={() => join(r)}>
                {t("join")}
              </Button>
            ) : asked.has(r.id) ? (
              <span role="status" className="text-sm text-ink-3">{t("asked")}</span>
            ) : (
              <Button size="sm" variant="secondary" className="pointer-coarse:h-11" disabled={pending} onClick={() => { setAsking(asking === r.id ? null : r.id); setError(null); }}>
                {t("ask")}
              </Button>
            )}
          </div>
          {asking === r.id ? (
            <div className="flex flex-col gap-2 pl-12">
              <Textarea aria-label={t("messageLabel", { name: r.name })} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t("note")} />
              <div className="flex gap-2">
                <Button size="sm" variant="primary" className="pointer-coarse:h-11" disabled={pending} onClick={() => ask(r)}>{t("send")}</Button>
                <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => setAsking(null)}>{t("cancel")}</Button>
              </div>
            </div>
          ) : null}
          {error?.id === r.id ? <p role="alert" className="pl-12 text-sm text-danger-ink">{error.text}</p> : null}
        </li>
      ))}
    </ul>
  );
}

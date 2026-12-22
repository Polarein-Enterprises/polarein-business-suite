"use client";

/* 7.8 GP-9: "Add people": pick people (and a role for the bulk action), then one result for each person and teamspace. */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { checkClass, Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { addPeopleToTeamspaces, type BulkRow } from "@/server/general/teamspace-admin-actions";

export type Person = { id: string; name: string; email: string };
const tall = "pointer-coarse:h-11";

export function TeamspaceAdminAdd({ people, teamspaceIds, withRole, onClose, onAdded }: { people: Person[]; teamspaceIds: string[]; withRole?: boolean; onClose: () => void; onAdded: () => void }) {
  const t = useTranslations("teamspaceAdmin");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [role, setRole] = useState<"member" | "owner">("member");
  const [done, setDone] = useState<{ rows: BulkRow[]; added: number; already: number; refused: number } | null>(null);
  const needle = q.trim().toLowerCase();
  const list = people.filter((p) => p.name.toLowerCase().includes(needle) || p.email.toLowerCase().includes(needle));

  const add = () =>
    start(async () => {
      setError(undefined);
      const r = await addPeopleToTeamspaces([...picked], teamspaceIds, role);
      if (!r.ok) return setError(r.error);
      setDone(r.data);
      onAdded();
    });

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={done ? t("add.results") : t("add.title")}
      footer={
        done ? (
          <Button variant="primary" className={tall} onClick={onClose}>
            {t("add.done")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" className={tall} onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button variant="primary" className={tall} disabled={pending || !picked.size} onClick={add}>
              {pending ? t("add.adding") : t("add.confirm", { count: picked.size })}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <>
          <p role="status" className="num text-sm text-ink">
            {t("add.summary", { added: done.added, already: done.already, refused: done.refused })}
          </p>
          <ul className="flex max-h-[45dvh] flex-col divide-y divide-line-faint overflow-y-auto text-sm">
            {done.rows.map((r) => (
              <li key={`${r.teamspaceId}:${r.userId}`} className="flex flex-col py-1.5">
                <span className="flex justify-between gap-3">
                  <span className="min-w-0 truncate text-ink">{t("add.pair", { person: r.person ?? "—", teamspace: r.teamspace ?? "—" })}</span>
                  <span className={r.status === "refused" ? "shrink-0 text-danger-ink" : "shrink-0 text-ink-3"}>{t(`add.status.${r.status}`)}</span>
                </span>
                {r.note ? <span className="text-ink-3">{r.note}</span> : null}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          <Input type="search" aria-label={t("add.search")} placeholder={t("add.search")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          {list.length ? (
            <ul className="flex max-h-[40dvh] flex-col overflow-y-auto">
              {list.map((p) => (
                <li key={p.id}>
                  <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm px-1 hover:bg-hover pointer-coarse:min-h-11">
                    <input type="checkbox" className={checkClass} checked={picked.has(p.id)} onChange={() => setPicked((s) => (s.has(p.id) ? new Set([...s].filter((id) => id !== p.id)) : new Set(s).add(p.id)))} />
                    <span className="min-w-0 truncate text-base text-ink">{p.name}</span>
                    <span className="ml-auto min-w-0 truncate text-sm text-ink-3">{p.email}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="py-2 text-sm text-ink-3">
              {t("add.none")}
            </p>
          )}
          {withRole ? (
            <Segmented label={t("add.role")} value={role} onChange={setRole} className="self-start [&_button]:pointer-coarse:h-11" options={(["member", "owner"] as const).map((v) => ({ value: v, label: t(`add.roles.${v}`) }))} />
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

"use client";

/*
 * 7.6 AC-10: share one saved table view with clients and choose what they see: fields, an extra filter, "their company only",
 * row peek, export and an Approval column. Rendered from the table's toolbar for people with Full access on a shared view.
 */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { selectClass } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { IconUsers } from "@/components/ui/icons";
import { changeViewScope, everyRowCount, listViewShares, shareView, unshareView } from "@/server/client-view-actions";
import type { FilterGroup } from "@/lib/views/spec";
import type { Prop } from "@/lib/props/types";
import { FilterEditor } from "./toolbar/FilterEditor";

type Data = Extract<Awaited<ReturnType<typeof listViewShares>>, { ok: true }>["data"];
type Scope = Data["shares"][number]["scope"];
const blank = (): Scope => ({ extraFilter: { op: "and", children: [] }, fieldIds: [], companyMode: false, allowRowPeek: false, allowExport: false, allowApproveProp: null });

export function ClientViewDialog({ viewId }: { viewId: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [who, setWho] = useState("");
  const [scope, setScope] = useState<Scope>(blank());
  const [expires, setExpires] = useState("");
  const [note, setNote] = useState("");
  const [every, setEvery] = useState<number | null>(null); // 7.6 AC-10: asked once more when nothing narrows the rows
  const [pending, start] = useTransition();
  const t = useTranslations("database.clientShare");

  const load = () => void listViewShares(viewId).then((r) => (r.ok ? setData(r.data) : setNote(r.error)));
  const edit = (id: string | "new") => {
    const s = data?.shares.find((x) => x.id === id);
    setEditing(id);
    setScope(s ? s.scope : blank());
    setExpires(s?.expiresOn ?? "");
    setWho("");
    setNote("");
    setEvery(null);
  };
  const save = () =>
    start(async () => {
      if (every === null) {
        const asked = await everyRowCount(viewId, scope);
        if (!asked.ok) return setNote(asked.error);
        if (asked.data !== null) return setEvery(asked.data);
      }
      const r =
        editing === "new"
          ? await shareView(viewId, who.startsWith("t:") ? { teamId: who.slice(2) } : { userId: who.slice(2) }, scope, expires || null)
          : await changeViewScope(editing!, scope, expires || null);
      if (!r.ok) return setNote(r.error);
      setEditing(null);
      setEvery(null);
      setNote("");
      load();
    });
  const patch = (p: Partial<Scope>) => (setEvery(null), setScope((s) => ({ ...s, ...p })));
  const toggle = (id: string) => patch({ fieldIds: scope.fieldIds.includes(id) ? scope.fieldIds.filter((x) => x !== id) : [...scope.fieldIds, id], ...(scope.allowApproveProp === id && scope.fieldIds.includes(id) ? { allowApproveProp: null } : {}) });
  const approvals = data?.fields.filter((f) => f.type === "approval" && scope.fieldIds.includes(f.id)) ?? [];
  const sw = (label: string, key: "companyMode" | "allowRowPeek" | "allowExport") => (
    <label className="flex min-h-11 items-center justify-between gap-3 text-sm text-ink min-[768px]:min-h-8">
      {label}
      <Switch checked={scope[key]} onChange={(e) => patch({ [key]: e.target.checked })} />
    </label>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (setOpen(o), o && (setEditing(null), setNote(""), load()))}
      trigger={
        <Button size="sm" variant="ghost" icon={<IconUsers size={14} />} title={t("hint")}>
          {t("button")}
        </Button>
      }
      title={t("title")}
    >
      <div className="flex flex-col gap-3">
        {note ? <p role="alert" className="text-sm text-danger-ink">{note}</p> : null}
        {editing === null ? (
          <>
            {data?.shares.map((s) => (
              <div key={s.id} className="flex min-h-11 items-center justify-between gap-2 border-b border-line">
                <span className="truncate text-sm text-ink">{s.label}</span>
                <span className="flex shrink-0 gap-1">
                  <Button size="sm" variant="ghost" onClick={() => edit(s.id)}>{t("edit")}</Button>
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => ((await unshareView(s.id)).ok ? load() : setNote(t("removeFailed"))))}>{t("remove")}</Button>
                </span>
              </div>
            ))}
            <Button variant="primary" onClick={() => edit("new")} disabled={!data}>{t("add")}</Button>
          </>
        ) : (
          <>
            {editing === "new" ? (
              <select aria-label={t("who")} className={selectClass} value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="">{t("choose")}</option>
                {data?.clients.map((c) => <option key={c.id} value={`u:${c.id}`}>{c.name} · {c.company}</option>)}
                {data?.groups.map((g) => <option key={g.id} value={`t:${g.id}`}>{t("group", { name: g.name })}</option>)}
              </select>
            ) : null}
            <fieldset className="flex flex-col">
              <legend className="mb-1 text-sm font-medium text-ink-2">{t("fields")}</legend>
              {data?.fields.map((f) => (
                <label key={f.id} title={f.allowed ? undefined : t("notAllowed")} className="flex min-h-11 items-center gap-2 text-sm text-ink min-[768px]:min-h-8">
                  <input type="checkbox" className="size-4 accent-(--accent)" disabled={!f.allowed} checked={scope.fieldIds.includes(f.id)} onChange={() => toggle(f.id)} />
                  <span className={f.allowed ? "" : "text-ink-3"}>{f.name}</span>
                </label>
              ))}
            </fieldset>
            <div className="flex items-center justify-between gap-3 text-sm text-ink">
              {t("matching")}
              <FilterEditor partHidden={data?.shares.find((x) => x.id === editing)?.hiddenFilter} props={(data?.filterProps ?? []) as Prop[]} people={[]} filter={scope.extraFilter as FilterGroup} onChange={(f) => patch({ extraFilter: f })} />
            </div>
            {sw(t("companyOnly"), "companyMode")}
            {sw(t("openRow"), "allowRowPeek")}
            {sw(t("exportCsv"), "allowExport")}
            <label className="flex min-h-11 items-center justify-between gap-3 text-sm text-ink min-[768px]:min-h-8">
              {t("approveColumn")}
              <select aria-label={t("approveColumn")} className={`${selectClass} max-w-48`} value={scope.allowApproveProp ?? ""} onChange={(e) => patch({ allowApproveProp: e.target.value || null })}>
                <option value="">{t("none")}</option>
                {approvals.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label className="flex min-h-11 items-center justify-between gap-3 text-sm text-ink min-[768px]:min-h-8">
              {t("endsOn")}
              <input type="date" className={`${selectClass} max-w-48`} value={expires} onChange={(e) => setExpires(e.target.value)} />
            </label>
            {every !== null ? <p role="alert" className="text-sm font-medium text-danger-ink">{t("everyRow", { count: every })}</p> : null}
            <div className="flex justify-end gap-2 pt-1">
              <Button onClick={() => setEditing(null)}>{t("cancel")}</Button>
              <Button variant="primary" onClick={save} disabled={pending || (editing === "new" && !who) || !scope.fieldIds.length}>{every === null ? t("save") : t("saveEveryRow")}</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

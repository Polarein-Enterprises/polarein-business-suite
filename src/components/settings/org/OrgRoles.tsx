"use client";

/* Settings ▸ Organisation ▸ Roles (7.6 AC-19, AC-20). The matrix prints ROLE_RULES, the same constant the gates read. Server: role-actions.ts. */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { ORG_CAPABILITIES, ORG_ROLES, ROLE_RULES, type OrgCapability, type RuleCell } from "@/lib/org";
import { assignRole, deleteRole, listRoles, saveRole, type RolesData } from "@/server/role-actions";
import type { OrgResult } from "@/server/org-run";
import { Button } from "@/components/ui/Button";
import { Input, selectClass } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { Section } from "./autosave";

const CELL: Record<string, string> = { true: "yes", false: "no", setting: "setting", own: "own" };
const cellOf = (c: RuleCell) => CELL[String(c)]!;
const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";
const td = "h-10 px-2 text-sm text-ink border-t border-line";

type Draft = { id?: string; name: string; capabilities: OrgCapability[] };

export function OrgRoles({ initial }: { initial: RolesData }) {
  const t = useTranslations("settings.org_roles");
  const ts = useTranslations("settings");
  const [data, setData] = useState(initial);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const act = (fn: () => Promise<OrgResult>, after?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await fn().catch(() => ({ ok: false as const, error: t("couldntSave") }));
      if (!r.ok) return setError(r.error);
      after?.();
      setData(await listRoles());
    });

  const toggle = (c: OrgCapability) => setDraft((d) => d && { ...d, capabilities: d.capabilities.includes(c) ? d.capabilities.filter((x) => x !== c) : [...d.capabilities, c] });

  return (
    <div className="flex flex-col gap-8">
      <Section title={t("builtInRoles")}>
        <ul className="flex flex-col divide-y divide-line min-[768px]:hidden">
          {ORG_CAPABILITIES.map((c) => (
            <li key={c} className="py-2">
              <p className="text-sm text-ink">{ts(`capability.${c}`)}</p>
              <dl className="mt-1 flex flex-col gap-0.5 text-sm">
                {ORG_ROLES.map((r) => {
                  const cell = cellOf(ROLE_RULES[r][c]);
                  return (
                    <div key={r} className="flex justify-between gap-2">
                      <dt className="text-ink-3">{ts(`role.${r}`)}</dt>
                      <dd className={cell === "no" ? "text-ink-3" : "text-ink"}>{t(`cell.${cell}`)}</dd>
                    </div>
                  );
                })}
              </dl>
            </li>
          ))}
        </ul>
        <div className="-mx-2 overflow-x-auto max-[767px]:hidden">
          <table className="w-full min-w-[520px] border-collapse">
            <thead>
              <tr>
                <th className={th} />
                {ORG_ROLES.map((r) => (
                  <th key={r} className={th}>
                    <Tooltip content={ts(`roleHint.${r}`)}>
                      <span>{ts(`role.${r}`)}</span>
                    </Tooltip>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ORG_CAPABILITIES.map((c) => (
                <tr key={c}>
                  <th scope="row" className={`${td} text-left font-normal`}>
                    {ts(`capability.${c}`)}
                  </th>
                  {ORG_ROLES.map((r) => {
                    const cell = cellOf(ROLE_RULES[r][c]);
                      const text = t(`cell.${cell}`), tip = t(`cellHint.${cell}`);
                    return (
                      <td key={r} className={td}>
                        <Tooltip content={tip}>
                          <span className={cell === "no" ? "text-ink-3" : undefined}>{text}</span>
                        </Tooltip>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title={t("customRoles")}>
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
        <ul className="flex flex-col">
          {data.roles.map((r) => {
            const holders = data.members.filter((m) => m.customRoleId === r.id);
            return (
              <li key={r.id} className="flex flex-col gap-2 border-t border-line py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-base text-ink">{r.name}</p>
                    <p className="text-sm text-ink-3">{r.capabilities.length ? r.capabilities.map((c) => ts(`capability.${c}`)).join(", ") : t("noExtraPowers")}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="secondary" className="max-[767px]:h-11" onClick={() => setDraft({ id: r.id, name: r.name, capabilities: [...r.capabilities] })}>
                      {t("edit")}
                    </Button>
                    <Tooltip content={holders.length ? t("goBackToMember", { count: holders.length }) : t("deleteThisRole")}>
                      <Button variant="ghost" className="max-[767px]:h-11" disabled={pending} onClick={() => confirm(t("deleteRoleName", { name: r.name })) && act(() => deleteRole(r.id))}>
                        {t("delete")}
                      </Button>
                    </Tooltip>
                  </div>
                </div>
                {holders.length ? <p className="text-sm text-ink-2">{holders.map((h) => h.name).join(", ")}</p> : null}
              </li>
            );
          })}
        </ul>
        {draft ? (
          <form
            className="flex flex-col gap-3 rounded-sm border border-line p-3"
            onSubmit={(e) => {
              e.preventDefault();
              act(() => saveRole(draft), () => setDraft(null));
            }}
          >
            <Input aria-label={t("roleName")} placeholder={t("roleName")} maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoFocus />
            <div className="flex flex-col">
              {ORG_CAPABILITIES.map((c) => (
                <label key={c} className="flex min-h-10 items-center gap-2 text-sm text-ink max-[767px]:min-h-11">
                  <input type="checkbox" className="size-4 accent-(--accent)" checked={draft.capabilities.includes(c)} onChange={() => toggle(c)} />
                  {ts(`capability.${c}`)}
                </label>
              ))}
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={pending || !draft.name.trim()} className="max-[767px]:h-11">
                {t("save")}
              </Button>
              <Button type="button" variant="ghost" className="max-[767px]:h-11" onClick={() => setDraft(null)}>
                {t("cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div>
            <Button variant="secondary" className="max-[767px]:h-11" onClick={() => setDraft({ name: "", capabilities: [] })}>
              {t("newRole")}
            </Button>
          </div>
        )}
      </Section>

      <Section title={t("members")}>
        <ul className="flex flex-col">
          {data.members.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 border-t border-line py-2">
              <div className="min-w-0">
                <p className="truncate text-base text-ink">{m.name}</p>
                <p className="truncate text-sm text-ink-3">{m.email}</p>
              </div>
              <select
                aria-label={t("roleFor", { name: m.name })}
                className={`${selectClass} w-auto max-w-[50%]`}
                value={m.customRoleId ?? ""}
                disabled={pending}
                onChange={(e) => act(() => assignRole(m.id, e.target.value || null))}
              >
                <option value="">{t("member")}</option>
                {data.roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

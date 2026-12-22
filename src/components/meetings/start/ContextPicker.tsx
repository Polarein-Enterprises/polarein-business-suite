"use client";

/*
 * 7.3 Where a meeting lives: personal, a teamspace (everyone in it can open the meeting) or a page or row. One select,
 * and the page search appears only when "A page or client" is chosen.
 */
import { cx } from "@/components/ui/cx";
import { useTranslations } from "next-intl";
import { fieldClass } from "@/components/ui/Input";
import type { Tr } from "../words";
import { PagePicker, type PageRef } from "./PagePicker";

export type ContextValue = { type: "personal" } | { type: "teamspace"; id: string; name: string } | { type: "page"; id: string; title: string } | { type: "page"; id: null; title: "" };
type Teamspace = { id: string; name: string; canAdd: boolean };

export const contextInput = (c: ContextValue) => (c.type === "personal" ? { type: "personal" as const } : c.type === "teamspace" ? { type: "teamspace" as const, id: c.id } : c.id ? { type: "page" as const, id: c.id } : undefined);

/** One line saying who can open the meeting, next to the picker. `t` is `useTranslations("meetings.context")`. */
export const contextHint = (c: ContextValue, t: Tr) => (c.type === "teamspace" ? t("inTeamspace", { name: c.name }) : c.type === "page" ? t("onPage") : t("personalHint"));

export function ContextPicker({ value, onChange, teamspaces, id }: { value: ContextValue; onChange: (c: ContextValue) => void; teamspaces: Teamspace[]; id?: string }) {
  const t = useTranslations("meetings.context");
  const key = value.type === "teamspace" ? `ts:${value.id}` : value.type;
  const pick = (k: string) => {
    if (k === "personal") return onChange({ type: "personal" });
    if (k === "page") return onChange({ type: "page", id: null, title: "" });
    const s = teamspaces.find((x) => `ts:${x.id}` === k);
    if (s) onChange({ type: "teamspace", id: s.id, name: s.name });
  };
  const addable = teamspaces.filter((s) => s.canAdd || (value.type === "teamspace" && value.id === s.id));
  return (
    <div className="flex flex-col items-start gap-2">
      <select id={id} value={key} onChange={(e) => pick(e.target.value)} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
        <option value="personal">{t("personal")}</option>
        {addable.length ? (
          <optgroup label={t("teamspace")}>
            {addable.map((s) => (
              <option key={s.id} value={`ts:${s.id}`}>
                {s.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        <option value="page">{t("pageOrClient")}</option>
      </select>
      {value.type === "page" ? <PagePicker value={value.id ? ({ id: value.id, title: value.title } satisfies PageRef) : null} onChange={(p) => onChange(p ? { type: "page", id: p.id, title: p.title } : { type: "page", id: null, title: "" })} placeholder={t("choosePage")} /> : null}
    </div>
  );
}

"use client";

/*
 * 7.3 Where a meeting lives: personal, a teamspace (everyone in it can open the meeting) or a page or row. One select,
 * and the page search appears only when "A page or client" is chosen.
 */
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { PagePicker, type PageRef } from "./PagePicker";

export type ContextValue = { type: "personal" } | { type: "teamspace"; id: string; name: string } | { type: "page"; id: string; title: string } | { type: "page"; id: null; title: "" };
type Teamspace = { id: string; name: string; canAdd: boolean };

export const contextInput = (c: ContextValue) => (c.type === "personal" ? { type: "personal" as const } : c.type === "teamspace" ? { type: "teamspace" as const, id: c.id } : c.id ? { type: "page" as const, id: c.id } : undefined);

/** One line saying who can open the meeting, next to the picker. */
export const contextHint = (c: ContextValue) =>
  c.type === "teamspace" ? `Everyone in ${c.name} can open this meeting, including people who join later.` : c.type === "page" ? "Linked to the page. Attendees can open it; who else can is set in Share." : "Only you and the people you invite can open it.";

export function ContextPicker({ value, onChange, teamspaces, id }: { value: ContextValue; onChange: (c: ContextValue) => void; teamspaces: Teamspace[]; id?: string }) {
  const key = value.type === "teamspace" ? `ts:${value.id}` : value.type;
  const pick = (k: string) => {
    if (k === "personal") return onChange({ type: "personal" });
    if (k === "page") return onChange({ type: "page", id: null, title: "" });
    const t = teamspaces.find((x) => `ts:${x.id}` === k);
    if (t) onChange({ type: "teamspace", id: t.id, name: t.name });
  };
  const addable = teamspaces.filter((t) => t.canAdd || (value.type === "teamspace" && value.id === t.id));
  return (
    <div className="flex flex-col items-start gap-2">
      <select id={id} value={key} onChange={(e) => pick(e.target.value)} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
        <option value="personal">Personal (only attendees)</option>
        {addable.length ? (
          <optgroup label="Teamspace">
            {addable.map((t) => (
              <option key={t.id} value={`ts:${t.id}`}>
                {t.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        <option value="page">A page or client…</option>
      </select>
      {value.type === "page" ? <PagePicker value={value.id ? ({ id: value.id, title: value.title } satisfies PageRef) : null} onChange={(p) => onChange(p ? { type: "page", id: p.id, title: p.title } : { type: "page", id: null, title: "" })} placeholder="Choose a page" /> : null}
    </div>
  );
}

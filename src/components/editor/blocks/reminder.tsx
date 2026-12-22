"use client";

/*
 * 4C "@remind" chips: inline content `reminder` with the time it fires (`at`, a UTC instant), its own id
 * (`mid`, the reminder's key) and who set it (`by`, the person reminded). The collab process reads chips
 * out of stored page bodies (server/reminders.ts) and delivers each to the Inbox once, at `at`.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { createReactInlineContentSpec, type DefaultReactSuggestionItem } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { IconClock } from "@/components/ui/icons";
import { parseRemind, remindLabel } from "@/lib/reminders";
import { uuid } from "@/lib/uuid";

/** "2026-12-14T15:30" in local time, for a datetime-local input. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function RemindChip({ at, onChange }: { at: string; onChange: (iso: string) => void }) {
  const t = useTranslations("editor.reminder");
  const input = useRef<HTMLInputElement>(null);
  const open = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.focus();
    }
  };
  useEffect(() => {
    if (!at) open(); // "Pick a date and time…" from the @ menu
  }, [at]);
  const past = Boolean(at) && new Date(at).getTime() < Date.now();
  return (
    <span className="pbs-mention" data-kind="reminder" contentEditable={false} title={past ? t("passed") : t("upcoming")}>
      <button type="button" onClick={open} className="inline-flex items-center gap-1">
        @{remindLabel(at, new Date(), t)} <IconClock size={12} />
      </button>
      <input
        ref={input}
        type="datetime-local"
        value={toLocalInput(at)}
        onChange={(e) => e.target.value && onChange(new Date(e.target.value).toISOString())}
        tabIndex={-1}
        aria-label={t("time")}
        className="pbs-mention-date"
      />
    </span>
  );
}

export const reminderSpec = createReactInlineContentSpec(
  { type: "reminder", propSchema: { at: { default: "" }, mid: { default: "" }, by: { default: "" } }, content: "none" },
  {
    render: ({ inlineContent: { props }, updateInlineContent }) => <RemindChip at={props.at} onChange={(at) => updateInlineContent({ type: "reminder", props: { ...props, at } })} />,
    toExternalHTML: ({ inlineContent: { props } }) => <span>@{remindLabel(props.at)} (reminder)</span>,
  },
);

/** "@remind …" items for the @ picker: the parsed time if the rest reads as one, else a few presets. Page editor only. */
export function reminderItems(editor: BlockNoteEditor<any, any, any>, me: string, query: string, t: ReturnType<typeof useTranslations>): DefaultReactSuggestionItem[] {
  const m = /^rem(?:i(?:n(?:d(?:\s+(.*))?)?)?)?$/i.exec(query.trim());
  if (!m || !("reminder" in editor.schema.inlineContentSchema)) return [];
  const now = new Date();
  const label = (d: Date) => remindLabel(d.toISOString(), now, (k) => t(`reminder.${k}`));
  const insert = (at: string) => () => editor.insertInlineContent([{ type: "reminder", props: { at, mid: uuid(), by: me } } as never, " "]);
  const parsed = m[1] ? parseRemind(m[1], now) : null;
  const tomorrow9 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
  const presets = parsed
    ? [{ at: parsed.toISOString(), title: label(parsed) }]
    : m[1]
      ? [] // typed something we can't read: only the picker
      : [
          { at: new Date(now.getTime() + 3600_000).toISOString(), title: t("reminder.inAnHour") },
          { at: tomorrow9.toISOString(), title: label(tomorrow9) },
        ];
  const icon = <IconClock size={18} />;
  return [
    ...presets.map((p) => ({ title: t("reminder.remindAt", { when: p.title }), subtext: t("reminder.atThisTime"), group: t("reminder.group"), icon, onItemClick: insert(p.at) })),
    { title: t("reminder.pick"), subtext: t("reminder.orType"), group: t("reminder.group"), icon, onItemClick: insert("") },
  ];
}

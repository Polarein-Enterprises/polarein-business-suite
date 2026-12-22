"use client";

/*
 * 7.3 Clients in the Start and Schedule dialogs: guest accounts picked by name, added after the meeting is saved with
 * the default client share (summary and action items, agenda, join link, attendee names). Shown only to people the
 * organisation lets share with clients, and only when there is a guest account to pick; nothing is sent to them.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { InfoTip } from "@/components/ui/InfoTip";
import { getPickerData } from "@/server/meeting-actions";

type Client = { id: string; name: string; email: string };

export function ClientPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const t = useTranslations("meetings.clientPicker");
  const [clients, setClients] = useState<Client[]>([]);
  useEffect(() => {
    let live = true;
    void getPickerData().then((r) => live && r.ok && r.data.canShareWithClients && setClients(r.data.people.filter((p) => p.guest)));
    return () => void (live = false);
  }, []);
  if (!clients.length) return null;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 inline-flex items-center gap-1 text-sm font-medium text-ink-2">{t("legend")} <InfoTip text={t("tip")} /></legend>
      <div className="flex flex-col">
        {clients.map((c) => (
          <label key={c.id} className="flex min-h-8 cursor-pointer items-center gap-2 text-base text-ink-2">
            <input type="checkbox" checked={value.includes(c.id)} onChange={() => toggle(c.id)} className="size-4 shrink-0 accent-(--accent)" />
            <span className="truncate">{c.name}</span>
            <span className="truncate text-sm text-ink-3">{c.email}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

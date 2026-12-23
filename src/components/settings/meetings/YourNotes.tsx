"use client";
/* Settings ▸ Meetings, the person's own part: the font of their meeting notes and whether an export ends with the transcript. */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { BASE_FONTS, HANDWRITTEN, MORE_FONTS, notesFaces } from "@/lib/page-fonts";
import { updateSettings } from "@/server/settings-actions";
import { AutoField, Section, selectClass, Switch, useAutosave } from "../org/autosave";

export type NotesPrefs = { "meetings.notesFont": string; "meetings.exportTranscript": string };
const GROUPS = ["Sans", "Serif", "Display", "Mono"] as const;

export function YourNotes({ prefs }: { prefs: NotesPrefs }) {
  const t = useTranslations("settings.meetings");
  const tc = useTranslations("settings.choices.meetings.notesFont");
  const tg = useTranslations("page.menu.fontGroup");
  const [v, setV] = useState(prefs);
  const { status, commit } = useAutosave(prefs, updateSettings);
  const put = (k: keyof NotesPrefs, value: string) => (setV((s) => ({ ...s, [k]: value })), commit(k, { [k]: value }));
  const font = v["meetings.notesFont"];
  const f = notesFaces(font);
  const hand = font === HANDWRITTEN.id;
  return (
    <Section title={t("yourNotes")} hint={t("yourNotesHint")}>
      <AutoField label={t("notesFont")} status={status("meetings.notesFont")}>
        {(p) => (
          <select {...p} value={font} onChange={(e) => put("meetings.notesFont", e.target.value)} className={selectClass}>
            <option value={HANDWRITTEN.id}>{tc(HANDWRITTEN.id)}</option>
            {BASE_FONTS.map((x) => <option key={x.id} value={x.id}>{tc(x.id)}</option>)}
            {GROUPS.map((g) => (
              <optgroup key={g} label={tg(g)}>
                {MORE_FONTS.filter((x) => x.group === g).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </optgroup>
            ))}
          </select>
        )}
      </AutoField>
      <div aria-hidden className="flex flex-col gap-1.5 text-ink">
        <p style={{ fontFamily: f.heading }} className={hand ? "text-[26px] leading-9 text-accent-text" : "text-[22px] leading-8 font-bold"}>{t("sampleHeading")}</p>
        <p style={{ fontFamily: f.subheading }} className="text-[17px] leading-6 font-semibold">{t("sampleSubheading")}</p>
        <p style={{ fontFamily: f.text ?? "var(--font-editor, var(--font-global))" }} className={hand ? "text-[17px] leading-7 font-light" : "text-base leading-6"}>{t("sampleText")}</p>
      </div>
      <AutoField label={t("exportTranscript")} status={status("meetings.exportTranscript")}>
        {(p) => <Switch {...p} checked={v["meetings.exportTranscript"] === "on"} onChange={(on) => put("meetings.exportTranscript", on ? "on" : "off")} />}
      </AutoField>
    </Section>
  );
}

"use client";
/*
 * 7.3 details panel (MT-1, MT-5, MT-13): length, type (template), language, linked project or client page (editable), owner.
 * The date is in the page header and the guests in the Guests card. What each share can see is in the Share dialog.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconChevronDown } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { dayKey } from "../list/group";
import { zonedToUtc } from "../list/sections";
import { listMeetingTemplates, updateMeetingDetails } from "@/server/meeting-actions";
import { clock } from "@/lib/meetings/transcript";
import { PagePicker } from "../start/PagePicker";
import Link from "next/link";
import { useUserLocale } from "@/i18n/user-locale";
import { act, fmtDate, LANGUAGES, type View } from "./shared";

const MODES = ["in_person", "online", "upload", "phone_call", "notes_only"];

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-8 grid-cols-[88px_minmax(0,1fr)] items-center gap-3 text-sm">
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  );
}

/* A compact select: a bordered chip as wide as its text, the native select laid invisibly over it (same pattern as the list's filter chips). */
function PropSelect({ label, value, shown, onChange, onFocus, children }: { label: string; value: string; shown: string; onChange: (v: string) => void; onFocus?: () => void; children: React.ReactNode }) {
  return (
    <label className="relative -ml-2 inline-flex h-7 max-w-full items-center gap-1.5 rounded-sm border border-line-input px-2 text-sm text-ink hover:bg-hover focus-within:outline-2 focus-within:outline-(--accent-mark)">
      <span className="truncate">{shown}</span>
      <IconChevronDown size={14} aria-hidden className="shrink-0 text-ink-3" />
      <select aria-label={label} value={value} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0">
        {children}
      </select>
    </label>
  );
}

export function Details({ view, onChanged, fail }: { view: View; onChanged: () => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.details");
  const tl = useTranslations("meetings.language");
  const loc = useUserLocale();
  const canEdit = view.level === "edit" || view.level === "full";
  const m = view.meeting;
  const languageName = (id: string) => ((LANGUAGES as readonly string[]).includes(id) ? tl(id) : undefined);
  const [templates, setTemplates] = useState<{ id: string; name: string }[] | null>(null);
  const [pendingType, setPendingType] = useState<string | null>(null); // a template id ("" = none) waiting for "Also change the note sections?"
  const typeName = m.templateId ? (templates?.find((t) => t.id === m.templateId)?.name ?? m.templateSnapshot.name ?? t("template")) : (m.templateSnapshot.name ?? t("blank"));
  const save = async (patch: Record<string, unknown>) => ((await act(updateMeetingDetails(view.id, patch), fail)) !== undefined ? onChanged() : undefined);
  return (
    <aside aria-label={t("label")} className="flex flex-col gap-4">
      <dl className="flex flex-col gap-1">
        {m.recordedMs ? <Row label={t("length")}><span className="num">{clock(m.recordedMs)}</span></Row> : null}
        <Row label={t("type")}>
          {canEdit ? (
            <PropSelect
              label={t("meetingType")}
              value={m.templateId ?? ""}
              shown={typeName}
              onFocus={() => templates || void act(listMeetingTemplates(), fail).then((t) => t && setTemplates(t.map((x) => ({ id: x.id, name: x.name }))))}
              onChange={(v) => v !== (m.templateId ?? "") && setPendingType(v)}
            >
              <option value="">{m.templateSnapshot.name && !m.templateId ? m.templateSnapshot.name : t("blank")}</option>
              {(templates ?? (m.templateId ? [{ id: m.templateId, name: m.templateSnapshot.name ?? t("template") }] : [])).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </PropSelect>
          ) : (
            (m.templateSnapshot.name ?? t("blank"))
          )}
        </Row>
        <Row label={t("modeLabel")}>{MODES.includes(m.mode) ? t(`mode.${m.mode}`) : m.mode}</Row>
        <Row label={t("language")}>
          {view.isOwner ? (
            <PropSelect label={t("language")} value={m.language} shown={languageName(m.language) ?? m.language} onChange={(v) => void save({ language: v })}>
              {LANGUAGES.map((id) => <option key={id} value={id}>{tl(id)}</option>)}
            </PropSelect>
          ) : (
            languageName(m.language)
          )}
        </Row>
        <Row label={t("owner")}>{view.owner?.name ?? t("unknown")}</Row>
        {view.stats ? (
          <Row label={t("activity")}>
            <span className="num">{t("views", { count: view.stats.views })}</span> {t("by", { count: view.stats.viewers, who: t("person", { count: view.stats.viewers }) })}
            {view.stats.lastEdit ? <span className="text-ink-3">{view.stats.lastEdit.name ? t("editedBy", { edited: t("lastEdited"), name: view.stats.lastEdit.name, date: fmtDate(view.stats.lastEdit.at, view.timeZone, undefined, loc) }) : t("editedOn", { edited: t("lastEdited"), date: fmtDate(view.stats.lastEdit.at, view.timeZone, undefined, loc) })}</span> : null}
          </Row>
        ) : null}
        <Row label={t("project")}>
          {canEdit ? (
            <PagePicker value={view.linkedPage?.id ? { id: view.linkedPage.id, title: view.linkedPage.title } : null} onChange={(p) => void save({ linkedPageId: p?.id ?? null })} className="-ml-2" />
          ) : view.linkedPage?.id ? (
            <Link href={`/p/${view.linkedPage.id}`} className="text-accent-text hover:underline">{view.linkedPage.title || t("untitled")}</Link>
          ) : (
            (view.linkedPage?.title ?? <span className="text-ink-3">{t("none")}</span>)
          )}
        </Row>
      </dl>
      <Dialog
        open={pendingType !== null}
        onOpenChange={(o) => !o && setPendingType(null)}
        title={<span title={t("switchTip")}>{t("switchTitle")}</span>}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingType(null)}>{t("cancel")}</Button>
            <Button variant="secondary" onClick={() => (void save({ templateId: pendingType || null }), setPendingType(null))}>{t("keep")}</Button>
            <Button variant="primary" onClick={() => (void save({ templateId: pendingType || null, switchSections: true }), setPendingType(null))}>{t("switch")}</Button>
          </>
        }
      />
    </aside>
  );
}

/** The date a held meeting took place, in the workspace time zone; saved with a button so half-typed values never go out. */
export function HeldAt({ iso, timeZone, onSave }: { iso: string; timeZone: string; onSave: (iso: string) => void }) {
  const t = useTranslations("meetings.details");
  const at = new Date(iso);
  const was = { date: dayKey(at, timeZone), time: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at) };
  const [date, setDate] = useState(was.date);
  const [time, setTime] = useState(was.time);
  const next = zonedToUtc(date, time, timeZone);
  const future = next !== null && next.getTime() > Date.now() + 60_000;
  const dirty = date !== was.date || time !== was.time;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Input aria-label={t("dateHeld")} type="date" value={date} max={dayKey(new Date(), timeZone)} onChange={(e) => setDate(e.target.value)} className="num h-8 w-36" />
      <Input aria-label={t("timeHeld")} type="time" value={time} onChange={(e) => setTime(e.target.value)} className="num h-8 w-28" />
      {dirty ? (
        <Button size="sm" variant="secondary" disabled={!next || future} onClick={() => next && onSave(next.toISOString())}>{t("save")}</Button>
      ) : null}
      {future ? <span className="w-full text-xs text-danger-ink">{t("future")}</span> : null}
    </span>
  );
}

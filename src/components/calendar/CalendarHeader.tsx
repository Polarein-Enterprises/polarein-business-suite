"use client";
import { useTranslations } from "next-intl";
import { Button, IconButton } from "@/components/ui/Button";
import { IconChevronLeft, IconChevronRight, IconMenu, IconPlus } from "@/components/ui/icons";
import { Segmented } from "@/components/ui/Segmented";
import type { ReactNode, Ref } from "react";
import type { CalendarView } from "./CalendarGrid";
import { ZoneLabel } from "./ZoneLabel";

const VIEWS = ["day", "week", "month"] as const;

/** The one header (DESIGN-7.4 §3.1): each control once. */
export function CalendarHeader(p: {
  title: string;
  view: CalendarView;
  timeZone: string;
  panelOpen: boolean;
  newRef: Ref<HTMLButtonElement>;
  settings: ReactNode;
  onToday: () => void;
  onPrev: () => void;
  onNext: () => void;
  onView: (v: CalendarView) => void;
  onScope: (s: "mine" | "team") => void;
  onPanel: () => void;
  onNew: () => void;
}) {
  const t = useTranslations("calendar.header");
  return (
    <header className="flex flex-wrap items-center gap-x-2 gap-y-2">
      <IconButton label={t("showPanel")} aria-pressed={p.panelOpen} icon={<IconMenu size={16} />} onClick={p.onPanel} className="min-[1100px]:hidden" />
      <Button size="sm" onClick={p.onToday} shortcut="T">{t("today")}</Button>
      <IconButton label={t("previous")} icon={<IconChevronLeft size={16} />} onClick={p.onPrev} />
      <IconButton label={t("next")} icon={<IconChevronRight size={16} />} onClick={p.onNext} />
      <h1 className="min-w-0 truncate text-lg font-semibold" aria-live="polite">{p.title}</h1>
      <span className="flex-1" />
      <Segmented label={t("calendar")} value="mine" onChange={(v) => p.onScope(v)} options={[{ value: "mine", label: t("mine") }, { value: "team", label: t("team") }]} />
      <Segmented label={t("view")} value={p.view} onChange={p.onView} options={VIEWS.map((value): { value: CalendarView; label: string } => ({ value, label: t(value) }))} />
      <ZoneLabel timeZone={p.timeZone} />
      {p.settings}
      <Button ref={p.newRef} magnetic size="sm" variant="primary" icon={<IconPlus size={14} />} onClick={p.onNew} shortcut="N" className="max-[767px]:hidden">{t("new")}</Button>
    </header>
  );
}

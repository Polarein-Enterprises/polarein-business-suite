"use client";

/* Which component draws each widget type, and its settings form (Home.tsx frames them). */
import type { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Settings as ComponentSettings } from "@/components/editor/components/Settings";
import type { Widget } from "@/lib/home-layout";
import { parseConfig, stringifyConfig } from "@/lib/components";
import { Activity, CountTeamspaceForm, Greeting, Meetings, MeetingsForm, QuickNote, Tasks, TasksForm, Visited } from "./hub";
import { Component, Favorites, GreetingForm, Inbox, Members, MembersForm, MyPages, Recent, RecentForm, Shared, Teamspaces, TeamspacesForm, Templates, componentTitle, type HomeData } from "./widgets";

/** `t` is useTranslations("workspace.home"), `tc` useTranslations("labels.component"). */
export function widgetTitle(w: Widget, t: ReturnType<typeof useTranslations<"workspace.home">>, tc: ReturnType<typeof useTranslations>) {
  if (w.type === "component") return componentTitle(w, tc, t("component"));
  if (w.type === "greeting") return w.settings.title || t("header");
  return t.has(`builtin.${w.type}.name`) ? t(`builtin.${w.type}.name`) : t("widget");
}

/** The widget's body. `toolbar` (Customize) goes in the header widget when it heads the page. */
export function WidgetBody({ w, data, toolbar, quickNote }: { w: Widget; data: HomeData; toolbar?: ReactNode; quickNote?: boolean }) {
  switch (w.type) {
    case "greeting":
      return <Greeting w={w} data={data} toolbar={toolbar} quickNote={quickNote} />;
    case "tasks":
      return <Tasks w={w} />;
    case "meetings":
      return <Meetings w={w} data={data} />;
    case "visited":
      return <Visited w={w} data={data} />;
    case "activity":
      return <Activity w={w} data={data} />;
    case "capture":
      return <QuickNote />;
    case "teamspaces":
      return <Teamspaces w={w} data={data} />;
    case "recent":
      return <Recent w={w} data={data} />;
    case "members":
      return <Members w={w} data={data} />;
    case "favorites":
      return <Favorites data={data} />;
    case "mypages":
      return <MyPages data={data} />;
    case "inbox":
      return <Inbox data={data} />;
    case "shared":
      return <Shared data={data} />;
    case "templates":
      return <Templates data={data} />;
    case "component":
      return <Component w={w} />;
  }
}

/** The settings control for edit mode: a form (Home.tsx puts it in a popover), the component's own gear, or null. */
export function widgetSettings(w: Widget, data: HomeData, set: (patch: Record<string, unknown>) => void): { form: ReactNode } | { own: ReactNode } | null {
  switch (w.type) {
    case "greeting":
      return { form: <GreetingForm w={w} set={set} /> };
    case "tasks":
      return { form: <TasksForm w={w} set={set} /> };
    case "meetings":
      return { form: <MeetingsForm w={w} set={set} /> };
    case "visited":
    case "activity":
      return { form: <CountTeamspaceForm w={w} data={data} set={set} /> };
    case "teamspaces":
      return { form: <TeamspacesForm w={w} set={set} /> };
    case "recent":
      return { form: <RecentForm w={w} data={data} set={set} /> };
    case "members":
      return { form: <MembersForm w={w} data={data} set={set} /> };
    case "component":
      return { own: <ComponentSettings kind={w.settings.kind} config={parseConfig(w.settings.config)} onChange={(c) => set({ config: stringifyConfig(c) })} /> };
    default:
      return null;
  }
}

"use client";

/*
 * The Workspace home (/): widgets on a 12-column grid (src/lib/home-layout.ts). "Customize" turns on edit mode:
 * drag a widget by its handle (or Space on the handle, arrows, Space) to reorder, pick ⅓ ⅔ or full width, hide or
 * show it, change its settings, add widgets, reset, or save the layout as the workspace default. Every change saves
 * on its own (debounced); "Done" leaves edit mode.
 */
import { useDndMonitor } from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { saveHomeLayout, saveWorkspaceHomeLayout } from "@/server/home-actions";
import { DragCard, type DragData } from "@/components/dnd/DndProvider";
import { Segmented } from "@/components/editor/components/Settings";
import { Button, IconButton } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconClose, IconEye, IconEyeOff, IconGear, IconGrip, IconPlus, IconSliders } from "@/components/ui/icons";
import { CATALOGUE } from "@/lib/components";
import { BUILTIN, DEFAULT_LAYOUT, HOME_KINDS, MAX_WIDGETS, SIZES, newWidget, type Layout, type Size, type Widget, type WidgetType } from "@/lib/home-layout";
import { useMotionPref } from "@/lib/motion";
import type { Kind } from "@/lib/components";
import { FrameCtx, Section, type HomeData } from "./widgets";
import { WidgetBody, widgetSettings, widgetTitle } from "./registry";
import { uuid } from "@/lib/uuid";

/** Width on the grid (container queries on it): phone, one column; tablet, two (S and M side by side, L and Full alone); desktop, the 12 columns. */
const SPAN: Record<Size, string> = {
  4: "@min-[640px]:col-span-6 @min-[1000px]:col-span-4",
  6: "@min-[640px]:col-span-6",
  8: "@min-[640px]:col-span-12 @min-[1000px]:col-span-8",
  12: "",
};
const LIST_SPRING = { duration: 400, easing: "var(--ease-spring-list)" };
const SAVE_DELAY = 500;
type From = "person" | "workspace" | "default";

export function Home({ initial, from: initialFrom, workspaceLayout, data }: { initial: Layout; from: From; workspaceLayout: Layout | null; data: HomeData }) {
  const router = useRouter();
  const motion = useMotionPref();
  const [layout, setLayout] = useState(initial);
  const [from, setFrom] = useState(initialFrom);
  const [wsLayout, setWsLayout] = useState(workspaceLayout);
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const t = useTranslations("workspace.home");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Layout | null>(null);

  /** Layout changes that aren't a drag (width, hide, add, remove, reset) morph with a view transition on the list spring. */
  const morph = (fn: () => void) => {
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (motion !== "full" || !vt) return fn();
    vt.call(document, () => flushSync(fn));
  };

  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    setStatus(t("saving"));
    void saveHomeLayout(next).then((r) => {
      setStatus(r.ok ? t("saved") : r.error);
      if (r.ok) refreshIfMissing(next);
    });
  };
  /** Shared with me and Today's meetings are only loaded when showing; a layout that switches one on needs the page's data again. */
  const refreshIfMissing = (l: Layout) => {
    const on = (t: string) => l.widgets.some((w) => w.type === t && !w.hidden);
    if ((data.shared === null && on("shared")) || (data.meetings === null && on("meetings"))) router.refresh();
  };
  // Leaving the page (or a hot reload) mid-debounce still saves.
  useEffect(() => {
    const away = () => flush();
    window.addEventListener("pagehide", away);
    return () => (window.removeEventListener("pagehide", away), flush());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (next: Layout, animate = true) => {
    const apply = () => {
      setLayout(next);
      setFrom("person");
    };
    if (animate) morph(apply);
    else apply();
    pending.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY);
  };
  const update = (id: string, patch: Partial<Widget>, animate = true) => change({ widgets: layout.widgets.map((w) => (w.id === id ? ({ ...w, ...patch } as Widget) : w)) }, animate);

  useDndMonitor({
    onDragEnd: ({ active, over }) => {
      const a = active.data.current as DragData | undefined;
      const o = over?.data.current as DragData | undefined;
      if (a?.kind !== "widget" || a.scope !== "home" || !o?.id || a.id === o.id) return;
      const ids = layout.widgets.map((w) => w.id);
      change({ widgets: arrayMove(layout.widgets, ids.indexOf(a.id!), ids.indexOf(o.id)) }, false);
    },
  });

  const add = (type: WidgetType, kind?: Kind) => {
    const hidden = type !== "component" ? layout.widgets.find((w) => w.type === type && w.hidden) : undefined;
    const w = hidden ? { ...hidden, hidden: false } : newWidget(type, uuid().slice(0, 8), kind);
    change({ widgets: hidden ? layout.widgets.map((x) => (x.id === w.id ? w : x)) : [...layout.widgets, w] });
    requestAnimationFrame(() => document.getElementById(`widget-${w.id}`)?.scrollIntoView({ block: "nearest", behavior: motion === "full" ? "smooth" : "auto" }));
  };

  const reset = () => {
    if (!confirm(t("resetConfirm", { to: wsLayout ? "workspace" : "default" }))) return;
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    morph(() => {
      setLayout(wsLayout ?? DEFAULT_LAYOUT);
      setFrom(wsLayout ? "workspace" : "default");
    });
    setStatus(t("saving"));
    void saveHomeLayout(null).then((r) => {
      setStatus(r.ok ? t("wasReset") : r.error);
      if (r.ok) refreshIfMissing(wsLayout ?? DEFAULT_LAYOUT);
    });
  };
  const saveAsDefault = () => {
    setStatus(t("saving"));
    void saveWorkspaceHomeLayout(layout).then((r) => {
      if (r.ok) setWsLayout(layout);
      setStatus(r.ok ? t("savedAsDefault") : r.error);
    });
  };
  const clearDefault = () => {
    if (!confirm(t("clearConfirm"))) return;
    setStatus(t("saving"));
    void saveWorkspaceHomeLayout(null).then((r) => {
      if (!r.ok) return setStatus(r.error);
      setWsLayout(null);
      if (from === "workspace") {
        morph(() => (setLayout(DEFAULT_LAYOUT), setFrom("default")));
        refreshIfMissing(DEFAULT_LAYOUT);
      }
      setStatus(t("defaultCleared"));
    });
  };
  const done = () => {
    flush();
    setEditing(false);
  };

  const shown = editing ? layout.widgets : layout.widgets.filter((w) => !w.hidden);
  const customize = (
    <Button size="sm" variant="ghost" icon={<IconSliders size={14} />} onClick={() => (setStatus(null), setEditing(true))} className="-mr-2.5">
      {t("customize")}
    </Button>
  );
  const greetingFirst = shown[0]?.type === "greeting";

  return (
    <div className="flex max-w-[1320px] flex-col gap-5">
      {/* Each widget morphs (view transitions) on the list spring: Reckon's motion tokens. */}
      <style>{`::view-transition-group(.home-widget){animation-duration:var(--duration-spring-list);animation-timing-function:var(--ease-spring-list)}`}</style>
      {editing ? (
        <div className="sticky top-0 z-20 -mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-canvas frost px-2 py-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-md font-semibold text-ink">{t("customizeHome")}</span>
            <span role="status" className="truncate text-sm text-ink-3">
              {status ?? t(`from.${from}`)}
            </span>
          </span>
          <AddWidget onAdd={add} full={layout.widgets.length >= MAX_WIDGETS} />
          <Button size="sm" variant="ghost" onClick={reset} disabled={from !== "person"}>
            {t("resetToDefault")}
          </Button>
          <Button size="sm" variant="ghost" onClick={saveAsDefault}>
            {t("saveAsDefault")}
          </Button>
          {wsLayout ? (
            <Button size="sm" variant="ghost" onClick={clearDefault}>
              {t("clearDefault")}
            </Button>
          ) : null}
          <Button size="sm" variant="primary" onClick={done}>
            {t("done")}
          </Button>
        </div>
      ) : greetingFirst || !shown.length ? null : ( /* empty home: its own "Customize home" button below is the only one */
        <div className="flex justify-end">{customize}</div>
      )}

      <div className="@container">
        <SortableContext items={shown.map((w) => `widget:${w.id}`)} strategy={rectSortingStrategy}>
          <div className="grid grid-cols-12 gap-4">
            {shown.map((w, i) => (
              <Frame key={w.id} w={w} editing={editing} data={data} onChange={(patch, animate) => update(w.id, patch, animate)} onRemove={() => change({ widgets: layout.widgets.filter((x) => x.id !== w.id) })}>
                <WidgetBody w={w} data={data} toolbar={i === 0 && !editing ? customize : undefined} quickNote={layout.widgets.some((x) => x.type === "capture" && !x.hidden)} />
              </Frame>
            ))}
          </div>
        </SortableContext>
        {!shown.length ? (
          <div className="flex flex-col items-start gap-3 border-t border-line py-6">
            <p className="text-sm text-ink-3">{t("empty")} {editing ? t("addAbove") : null}</p>
            {editing ? null : (
              <Button size="sm" variant="primary" icon={<IconSliders size={14} />} onClick={() => (setStatus(null), setEditing(true))}>
                {t("customizeHome")}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** One widget on the grid. In edit mode: a dashed hairline, the drag handle and the widget's controls. */
function Frame({ w, editing, data, onChange, onRemove, children }: { w: Widget; editing: boolean; data: HomeData; onChange: (patch: Partial<Widget>, animate?: boolean) => void; onRemove: () => void; children: ReactNode }) {
  const t = useTranslations("workspace.home");
  const tc = useTranslations("labels.component");
  const title = widgetTitle(w, t, tc);
  const s = useSortable({
    id: `widget:${w.id}`,
    disabled: !editing,
    transition: LIST_SPRING,
    data: {
      kind: "widget",
      id: w.id,
      label: title,
      scope: "home",
      accepts: ["widget"],
      overlay: () => <DragCard className="items-start rounded-md border border-dashed border-line-strong p-3 font-semibold">{title}</DragCard>,
    } satisfies DragData & { accepts: DragData["kind"][] },
  });
  const settings = editing ? widgetSettings(w, data, (patch) => onChange({ settings: { ...w.settings, ...patch } } as Partial<Widget>, false)) : null;
  const frame = editing
    ? {
        grip: (
          <button
            type="button"
            ref={s.setActivatorNodeRef}
            {...s.attributes}
            {...s.listeners}
            aria-label={t("move", { title })}
            aria-roledescription={t("dragRole")}
            className="-ml-1 grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink active:cursor-grabbing"
          >
            <IconGrip size={14} />
          </button>
        ),
        controls: (
          <span className="flex shrink-0 items-center gap-1">
            <span className="hidden @min-[320px]:block">
              <Segmented label={t("widthOf", { title })} value={String(w.size)} onChange={(v) => onChange({ size: Number(v) as Size })} options={SIZES.map((n) => [String(n), t(`size.${n}`)])} />
            </span>
            <IconButton size="sm" label={w.hidden ? t("show", { title }) : t("hide", { title })} icon={w.hidden ? <IconEyeOff size={15} /> : <IconEye size={15} />} onClick={() => onChange({ hidden: !w.hidden })} aria-pressed={w.hidden} />
            {settings && "own" in settings ? settings.own : null}
            {settings && "form" in settings ? (
              <Popover align="end" className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col gap-3 overflow-y-auto overscroll-contain p-3" trigger={<IconButton size="sm" label={t("settingsOf", { title })} icon={<IconGear size={15} />} />}>
                {settings.form}
              </Popover>
            ) : null}
            <IconButton size="sm" label={t("remove", { title })} icon={<IconClose size={15} />} onClick={onRemove} />
          </span>
        ),
      }
    : null;
  return (
    <div
      id={`widget-${w.id}`}
      ref={s.setNodeRef}
      style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition, viewTransitionName: `home-${w.id}`, viewTransitionClass: "home-widget" } as React.CSSProperties}
      className={cx(
        "group/component @container col-span-12 min-w-0",
        SPAN[w.size],
        editing && "rounded-md outline-dashed outline-[length:var(--hairline)] outline-offset-4 outline-line-strong",
        s.isDragging && "opacity-40",
      )}
    >
      <FrameCtx.Provider value={frame}>
        {editing && w.hidden ? (
          <div className="h-full opacity-60">
            <Section title={title}>
              <p className="py-3 text-sm text-ink-3">{t("hidden")}</p>
            </Section>
          </div>
        ) : (
          children
        )}
      </FrameCtx.Provider>
    </div>
  );
}

function AddWidget({ onAdd, full }: { onAdd: (type: WidgetType, kind?: Kind) => void; full: boolean }) {
  const [open, setOpen] = useState(false);
  const t = useTranslations("workspace.home");
  const tc = useTranslations("labels.component");
  const pick = (type: WidgetType, kind?: Kind) => (onAdd(type, kind), setOpen(false));
  const item = (key: string, name: string, description: string, onClick: () => void) => (
    <li key={key}>
      <button type="button" onClick={onClick} className="flex w-full flex-col items-start rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-hover">
        <span className="text-base text-ink">{name}</span>
        <span className="text-sm text-ink-3">{description}</span>
      </button>
    </li>
  );
  const components = CATALOGUE.filter((c) => c.kind && c.kind !== "mytasks" && (HOME_KINDS as string[]).includes(c.kind));
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto overscroll-contain p-2"
      trigger={
        <Button size="sm" variant="secondary" icon={<IconPlus size={14} />} disabled={full}>
          {t("addWidget")}
        </Button>
      }
    >
      <p className="px-2 pt-1 pb-1 text-xs font-medium text-ink-3">{t("home")}</p>
      <ul className="flex flex-col">
        {BUILTIN.map((b) => item(b.type, t(`builtin.${b.type}.name`), t(`builtin.${b.type}.description`), () => pick(b.type)))}
      </ul>
      <p className="px-2 pt-3 pb-1 text-xs font-medium text-ink-3">{t("pageComponents")}</p>
      <ul className="flex flex-col">{components.map((c) => item(c.key, tc(`${c.key}.name`), tc(`${c.key}.description`), () => pick("component", c.kind!)))}</ul>
    </Popover>
  );
}

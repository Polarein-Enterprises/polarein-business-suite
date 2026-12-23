"use client";

/*
 * 7.2.14 Dashboard view (`pages.kind === "dashboard"`): combines linked database views, charts and KPI
 * figures from several tables in a 2-column grid. Each change saves one widget by id (dashboard-actions.ts),
 * so co-editors don't overwrite each other and the other widgets keep their data.
 */
import type { LinkLevel } from "@/lib/access";
import { PageModeProvider, PageModeToggle, usePageMode } from "@/components/page/PageMode";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DropdownMenu as DM } from "radix-ui";
import { Fragment, useEffect, useRef, useState, useTransition, type ComponentType } from "react";
import { movePage, setFavorite, updatePageMeta } from "@/server/actions";
import { addDashboardWidget, removeDashboardWidget, updateDashboardWidget } from "@/server/dashboard-actions";
import { createLinkedView, listTablesForLinkedView } from "@/server/linked-view-actions";
import { menuClass, itemClass } from "@/components/database/AddMenu";
import { EmbeddedDatabaseView } from "@/components/database/EmbeddedDatabaseView";
import { COMMENTS_EVENT, CommentsButton } from "@/components/editor/CommentsButton";
import { ComponentBody } from "@/components/editor/components/ComponentBlock";
import { Settings } from "@/components/editor/components/Settings";
import { Destinations } from "@/components/page-tools/Destinations";
import { PageStats } from "@/components/page-tools/PageStats";
import { usePageActions } from "@/components/page-tools/PageMenu";
import { MakeCopyDialog } from "@/components/share/MakeCopy";
import { PublicBanner, ShareButton } from "@/components/share/SharePopover";
import { SendHost } from "@/components/share/SendDialog";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconClose, IconCopy, IconEye, IconLink, IconMore, IconPlus, IconTable, IconTrash } from "@/components/ui/icons";
import { FavStar } from "@/components/page/FavStar";
import { atLeast, type Level } from "@/lib/access";
import { useLiveTitle } from "@/lib/live-page";
import { DEFAULTS } from "@/lib/components";
import type { DashboardWidget } from "@/lib/dashboards";
import { uuid } from "@/lib/uuid";

const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level; commentsOnly?: boolean }>;

type Crumb = { id: string; title: string; iconEmoji: string | null };
type Patch = Partial<Omit<DashboardWidget, "id" | "kind" | "denied">>;


function DashboardPageViewInner({
  page,
  home,
  crumbs,
  isFavorite,
  initialWidgets,
  userName,
  level = "edit",
  publicLink = null,
}: {
  page: { id: string; title: string; iconEmoji: string | null };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  initialWidgets: DashboardWidget[];
  userName: string;
  level?: Level;
  publicLink?: LinkLevel | null;
}) {
  const t = useTranslations("databaseViews");
  const router = useRouter();
  const { editing } = usePageMode();
  const mayEdit = atLeast(level, "edit");
  const canEdit = mayEdit && editing; // Present hides the widget editing (PageMode.tsx)
  const [title, setTitle] = useState(page.title);
  useLiveTitle(page.id, setTitle); // renamed from the sidebar
  const [fav, setFav] = useState(isFavorite);
  const [widgets, setWidgets] = useState<DashboardWidget[]>(initialWidgets);
  const [tables, setTables] = useState<{ id: string; title: string; iconEmoji: string | null }[] | null>(null);
  const [removing, setRemoving] = useState<DashboardWidget | null>(null);
  const [moving, setMoving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [, start] = useTransition();
  const { status, show } = useUndo();
  const actions = usePageActions(page.id, home.href, show);
  // Settings typed into a widget save once the typing pauses: one timer and one pending patch per widget.
  const pending = useRef(new Map<string, { patch: Patch; timer: ReturnType<typeof setTimeout> }>());

  // Leaving the page saves settings still waiting for their pause.
  useEffect(() => {
    const map = pending.current;
    return () => {
      for (const [id, p] of map) {
        clearTimeout(p.timer);
        void updateDashboardWidget(page.id, id, p.patch);
      }
      map.clear();
    };
  }, [page.id]);

  const needsTables = widgets.some((w) => w.kind === "view" && !w.viewId && !w.denied);
  useEffect(() => {
    if (!needsTables || tables) return;
    void listTablesForLinkedView().then((r) => setTables(r.ok ? r.data : []));
  }, [needsTables, tables]);

  const fail = (error: string) => show(error);

  const addWidget = (kind: DashboardWidget["kind"]) => {
    const widget: DashboardWidget = { id: uuid().slice(0, 8), kind, span: kind === "view" ? 2 : 1, config: { ...DEFAULTS } };
    setWidgets((ws) => [...ws, widget]);
    start(async () => {
      const r = await addDashboardWidget(page.id, widget);
      if (!r.ok) {
        setWidgets((ws) => ws.filter((w) => w.id !== widget.id));
        fail(r.error);
      }
    });
  };

  const save = (id: string, patch: Patch) =>
    start(async () => {
      const r = await updateDashboardWidget(page.id, id, patch);
      if (!r.ok) fail(r.error);
    });

  const updateWidget = (id: string, patch: Patch, debounce = false) => {
    setWidgets((ws) => ws.map((w) => (w.id === id ? { ...w, ...patch } : w)));
    const p = pending.current.get(id);
    if (p) clearTimeout(p.timer);
    const merged = { ...p?.patch, ...patch };
    if (!debounce) {
      pending.current.delete(id);
      return save(id, merged);
    }
    pending.current.set(id, { patch: merged, timer: setTimeout(() => (pending.current.delete(id), save(id, merged)), 500) });
  };

  const removeWidget = (w: DashboardWidget) => {
    const p = pending.current.get(w.id);
    if (p) clearTimeout(p.timer);
    pending.current.delete(w.id);
    setWidgets((ws) => ws.filter((x) => x.id !== w.id));
    start(async () => {
      const r = await removeDashboardWidget(page.id, w.id);
      if (!r.ok) {
        setWidgets((ws) => [...ws, w]);
        fail(r.error);
      }
    });
  };

  const pickTable = (w: DashboardWidget, t: { id: string; title: string }) =>
    start(async () => {
      const r = await createLinkedView({ hostPageId: page.id, hostBlockId: w.id, databaseId: t.id });
      if (!r.ok) return fail(r.error);
      updateWidget(w.id, { viewId: r.data.viewId, databaseId: t.id, title: t.title });
    });

  const sep = <span className="text-ink-4">/</span>;

  return (
    <article className="flex w-full max-w-[1200px] flex-col gap-6 pb-16">
      {/* Phones: the breadcrumb is one truncating line without the dashboard's own name (the top bar shows it); the buttons wrap under it. */}
      <div className="flex items-center gap-2 max-sm:flex-wrap">
        <nav aria-label={t("dashboard.breadcrumb")} className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2 max-sm:basis-full sm:flex-wrap">
          <Link href={home.href} className="inline-flex min-w-0 max-w-48 items-center gap-1 hover:text-ink">
            <TeamspaceIcon emoji={home.iconEmoji} url={home.iconUrl} size={14} />
            <span className="truncate">{home.name}</span>
          </Link>
          {crumbs.map((c) => (
            <Fragment key={c.id}>
              {sep}
              <Link href={`/p/${c.id}`} className="inline-flex min-w-0 max-w-48 items-center gap-1 hover:text-ink">
                {c.iconEmoji ? <span className="shrink-0 leading-none">{c.iconEmoji}</span> : null}
                <span className="truncate">{c.title || t("untitled")}</span>
              </Link>
            </Fragment>
          ))}
          <span className="contents max-sm:hidden">
            {sep}
            <span aria-current="page" className="max-w-48 truncate text-ink">
              {title || t("dashboard.untitled")}
            </span>
          </span>
        </nav>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {/* 7.4: dashboards have no page menu of their own, so their analytics open from "N views" (editors only). */}
          {mayEdit ? <PageStats pageId={page.id} mountPanel /> : null}
          {mayEdit ? null : <span className="text-sm text-ink-3">{level === "comment" ? t("dashboard.canComment") : t("dashboard.viewOnly")}</span>}
          <PageModeToggle />
          <ShareButton pageId={page.id} />
          <SendHost pageId={page.id} notify={show} />
          <IconButton
            data-tour="page-star"
            label={fav ? t("dashboard.removeFavorite") : t("dashboard.addFavorite")}
            icon={<FavStar on={fav} />}
            onClick={() => {
              setFav(!fav);
              start(async () => void (await setFavorite(page.id, !fav)));
            }}
          />
          <CommentsButton />
          <DM.Root modal={false}>
            <DM.Trigger asChild>
              <IconButton label={t("dashboard.options")} icon={<IconMore size={16} />} />
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" sideOffset={4} collisionPadding={12} className={menuClass}>
                <DM.Item className={itemClass} onSelect={() => void actions.copyLink()}>
                  <IconLink size={15} /> {t("dashboard.copyLink")}
                </DM.Item>
                <DM.Item className={itemClass} onSelect={() => window.dispatchEvent(new Event(COMMENTS_EVENT))}>
                  <IconEye size={15} /> {t("dashboard.comments")}
                </DM.Item>
                {canEdit ? (
                  <>
                    <DM.Item className={itemClass} onSelect={() => setCopying(true)}>
                      <IconCopy size={15} /> {t("dashboard.duplicate")}
                    </DM.Item>
                    <DM.Item className={itemClass} onSelect={() => setMoving(true)}>
                      <IconArrowUpRight size={15} /> {t("dashboard.moveTo")}
                    </DM.Item>
                    <DM.Separator className="my-1 h-px bg-line" />
                    <DM.Item className={itemClass} onSelect={() => actions.trash()}>
                      <IconTrash size={15} /> {t("dashboard.trash")}
                    </DM.Item>
                  </>
                ) : null}
              </DM.Content>
            </DM.Portal>
          </DM.Root>
        </span>
      </div>

      <PublicBanner level={publicLink} />
      <Editor pageId={page.id} userName={userName} level={level} commentsOnly />

      {/* Under sm the add buttons take their own row, so the title keeps the full width. */}
      <header className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {canEdit ? (
            <input
              value={title}
              aria-label={t("dashboard.title")}
              placeholder={t("dashboard.untitled")}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); // blur saves
              }}
              onBlur={() => {
                if (title !== page.title) start(async () => void (await updatePageMeta(page.id, { title })));
              }}
              className="w-full min-w-0 bg-transparent text-page-title font-bold text-ink outline-none max-sm:min-h-11 placeholder:text-ink-4"
            />
          ) : (
            <h1 className="min-w-0 truncate text-page-title font-bold text-ink">{title || t("dashboard.untitled")}</h1>
          )}
        </div>
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {(["view", "chart", "kpi"] as const).map((k) => (
              <Button key={k} size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => addWidget(k)}>
                {t(`dashboard.kind.${k}`)}
              </Button>
            ))}
          </div>
        ) : null}
      </header>

      {!widgets.length ? (
        <div className="flex flex-col items-start gap-3 py-6">
          <p className="text-base text-ink-2">{canEdit ? t("dashboard.noWidgets") : t("dashboard.isEmpty")}</p>
          {canEdit ? (
            <Button variant="primary" icon={<IconPlus size={14} />} onClick={() => addWidget("view")}>
              {t("dashboard.addView")}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {widgets.map((w) => (
            <section
              key={w.id}
              className={cx(
                "group/component flex min-w-0 flex-col gap-3 rounded-md border border-line bg-surface-raised p-4 max-sm:p-3",
                w.span === 2 ? "md:col-span-2" : "md:col-span-1",
                // Linked views keep still (a translate would trap their fixed toasts); charts and numbers get a hairline that darkens on hover.
                w.kind === "view" ? "shadow-xs" : "lift",
              )}
            >
              <div className="-my-1 flex min-h-7 items-center justify-between gap-2">
                <h2 className="min-w-0 truncate text-sm font-semibold text-ink">{(!w.denied && (w.title || w.config?.title)) || t(`dashboard.kind.${w.kind}`)}</h2>
                {canEdit ? (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button size="sm" variant="ghost" onClick={() => updateWidget(w.id, { span: w.span === 2 ? 1 : 2 })} className="hidden text-xs text-ink-3 md:inline-flex">
                      {w.span === 2 ? t("dashboard.halfWidth") : t("dashboard.fullWidth")}
                    </Button>
                    {w.kind !== "view" && !w.denied ? (
                      <Settings kind={w.kind} config={w.config ?? DEFAULTS} onChange={(config) => updateWidget(w.id, { config }, true)} />
                    ) : null}
                    <IconButton label={t("dashboard.removeWidget")} icon={<IconClose size={14} />} size="sm" className="text-ink-3" onClick={() => setRemoving(w)} />
                  </div>
                ) : null}
              </div>

              {w.denied ? (
                <p className="py-2 text-sm text-ink-3">{t("dashboard.noAccess")}</p>
              ) : w.kind === "view" ? (
                w.viewId ? (
                  <EmbeddedDatabaseView viewId={w.viewId} compact />
                ) : canEdit ? (
                  <div className="flex flex-col gap-2 py-1">
                    <p className="text-sm text-ink-3">{tables === null ? t("dashboard.loadingTables") : tables.length ? t("dashboard.pickTable") : t("dashboard.noTables")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {tables?.map((table) => (
                        <Button
                          key={table.id}
                          size="sm"
                          onClick={() => pickTable(w, table)}
                          icon={table.iconEmoji ? <span>{table.iconEmoji}</span> : <IconTable size={15} className="text-ink-3" />}
                          className="max-w-full"
                        >
                          <span className="truncate">{table.title || t("untitled")}</span>
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="py-2 text-sm text-ink-3">{t("dashboard.noTableChosen")}</p>
                )
              ) : (
                <ComponentBody kind={w.kind} c={w.config ?? DEFAULTS} />
              )}
            </section>
          ))}
        </div>
      )}

      <Dialog
        open={Boolean(removing)}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t("dashboard.removeTitle")}
        description={removing?.kind === "view" ? t("dashboard.removeView") : t("dashboard.removeOther")}
        footer={
          <>
            <DialogClose asChild>
              <Button variant="ghost">{t("cancel")}</Button>
            </DialogClose>
            <Button
              variant="danger"
              onClick={() => {
                if (removing) removeWidget(removing);
                setRemoving(null);
              }}
            >
              {t("dashboard.remove")}
            </Button>
          </>
        }
      />
      {copying ? <MakeCopyDialog pageId={page.id} onClose={() => setCopying(false)} /> : null}
      {moving ? (
        <Dialog open onOpenChange={(o) => !o && setMoving(false)} title={t("dashboard.moveTitle")} description={t("dashboard.moveDescription", { title: title || t("dashboard.untitled") })}>
          <Destinations
            exclude={page.id}
            onSelect={async (d) => {
              const r = await movePage({ pageId: page.id, parentId: d.parentId, teamspaceId: d.teamspaceId });
              if (!r.ok) return show(r.error);
              setMoving(false);
              show(t("dashboard.movedTo", { place: d.label }));
              router.refresh();
            }}
          />
        </Dialog>
      ) : null}
      <UndoStatus status={status} toast />
    </article>
  );
}

export function DashboardPageView(props: Parameters<typeof DashboardPageViewInner>[0]) {
  return (
    <PageModeProvider canEdit={atLeast(props.level ?? "edit", "edit")}>
      <DashboardPageViewInner {...props} />
    </PageModeProvider>
  );
}

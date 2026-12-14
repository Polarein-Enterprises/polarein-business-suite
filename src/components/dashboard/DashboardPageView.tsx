"use client";

/*
 * 7.2.14 Dashboard view (`pages.kind === "dashboard"`): combines linked database views, charts and KPI
 * figures from several tables in a clean 2-column grid.
 */
import Link from "next/link";
import { Fragment, useEffect, useState, useTransition } from "react";
import { setFavorite, updatePageMeta } from "@/server/actions";
import { saveDashboardWidgets } from "@/server/dashboard-actions";
import { createLinkedView, listTablesForLinkedView } from "@/server/linked-view-actions";
import { EmbeddedDatabaseView } from "@/components/database/EmbeddedDatabaseView";
import { ComponentBody } from "@/components/editor/components/ComponentBlock";
import { Settings } from "@/components/editor/components/Settings";
import { PublicBanner, ShareButton } from "@/components/share/SharePopover";
import { SendButton } from "@/components/share/SendDialog";
import { Button, IconButton } from "@/components/ui/Button";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { IconClose, IconDashboard, IconPlus, IconStar, IconStarFilled } from "@/components/ui/icons";
import { atLeast, type Level } from "@/lib/access";
import { DEFAULTS } from "@/lib/components";
import type { DashboardWidget } from "@/lib/dashboards";

type Crumb = { id: string; title: string; iconEmoji: string | null };

export function DashboardPageView({
  page,
  home,
  crumbs,
  isFavorite,
  initialWidgets,
  level = "edit",
  publicLink = null,
}: {
  page: { id: string; title: string; iconEmoji: string | null };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  initialWidgets: DashboardWidget[];
  level?: Level;
  publicLink?: "view" | "comment" | null;
}) {
  const canEdit = atLeast(level, "edit");
  const [title, setTitle] = useState(page.title);
  const [fav, setFav] = useState(isFavorite);
  const [widgets, setWidgets] = useState<DashboardWidget[]>(initialWidgets);
  const [pickingTableFor, setPickingTableFor] = useState<string | null>(null);
  const [tables, setTables] = useState<{ id: string; title: string; iconEmoji: string | null }[]>([]);
  const [, start] = useTransition();

  useEffect(() => {
    if (!pickingTableFor || tables.length) return;
    void listTablesForLinkedView().then((r) => {
      if (r.ok) setTables(r.data);
    });
  }, [pickingTableFor, tables.length]);

  const commitWidgets = (next: DashboardWidget[]) => {
    setWidgets(next);
    start(async () => {
      const r = await saveDashboardWidgets(page.id, next);
      if (!r.ok) alert(r.error);
    });
  };

  const addWidget = (kind: DashboardWidget["kind"]) => {
    const id = crypto.randomUUID().slice(0, 8);
    const widget: DashboardWidget = {
      id,
      kind,
      span: kind === "view" ? 2 : 1,
      config: { ...DEFAULTS },
    };
    commitWidgets([...widgets, widget]);
    if (kind === "view") setPickingTableFor(id);
  };

  const updateWidget = (id: string, patch: Partial<DashboardWidget>) => {
    commitWidgets(widgets.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  };

  const removeWidget = (id: string) => {
    commitWidgets(widgets.filter((w) => w.id !== id));
  };

  const sep = <span className="text-ink-3">/</span>;

  return (
    <article className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 pb-16">
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-ink-2">
          <Link href={home.href} className="hover:text-ink">
            <TeamspaceIcon emoji={home.iconEmoji} url={home.iconUrl} size={14} className="mr-1 align-[-2px]" />
            {home.name}
          </Link>
          {crumbs.map((c) => (
            <Fragment key={c.id}>
              {sep}
              <Link href={`/p/${c.id}`} className="max-w-48 truncate hover:text-ink">
                {c.iconEmoji ? `${c.iconEmoji} ` : ""}
                {c.title || "Untitled"}
              </Link>
            </Fragment>
          ))}
          {sep}
          <span aria-current="page" className="max-w-48 truncate text-ink">
            {title || "Untitled dashboard"}
          </span>
        </nav>
        <span className="ml-auto flex items-center gap-1">
          <ShareButton pageId={page.id} />
          <SendButton pageId={page.id} />
          <IconButton
            label={fav ? "Remove from Favorites" : "Add to Favorites"}
            icon={fav ? <IconStarFilled size={16} /> : <IconStar size={16} />}
            onClick={() => {
              setFav(!fav);
              start(async () => void (await setFavorite(page.id, !fav)));
            }}
          />
        </span>
      </div>

      <PublicBanner level={publicLink} />

      <header className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <IconDashboard size={28} className="shrink-0 text-ink-3" />
          {canEdit ? (
            <input
              value={title}
              aria-label="Dashboard title"
              placeholder="Untitled dashboard"
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => {
                if (title !== page.title) start(async () => void (await updatePageMeta(page.id, { title })));
              }}
              className="w-full min-w-0 bg-transparent text-page-title font-semibold text-ink outline-none placeholder:text-ink-3"
            />
          ) : (
            <h1 className="truncate text-page-title font-semibold text-ink">{title || "Untitled dashboard"}</h1>
          )}
        </div>
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => addWidget("view")}>
              Linked view
            </Button>
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => addWidget("chart")}>
              Chart
            </Button>
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => addWidget("kpi")}>
              Number
            </Button>
          </div>
        ) : null}
      </header>

      {!widgets.length ? (
        <div className="rounded-md border border-dashed border-line px-6 py-12 text-center">
          <p className="text-base text-ink-2">Build a multi-table dashboard by adding linked views, charts or KPI numbers.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {widgets.map((w) => (
            <section
              key={w.id}
              className={cx(
                "flex flex-col gap-2 rounded-md border border-line bg-surface/20 p-4",
                w.span === 2 ? "md:col-span-2" : "md:col-span-1",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold text-ink-2">
                  {w.title || w.config?.title || (w.kind === "view" ? "Linked view" : w.kind === "chart" ? "Chart" : "Number")}
                </span>
                {canEdit ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => updateWidget(w.id, { span: w.span === 2 ? 1 : 2 })}
                      className="rounded px-1.5 py-0.5 text-xs text-ink-3 hover:bg-hover hover:text-ink"
                      title="Toggle width"
                    >
                      {w.span === 2 ? "Full width" : "Half width"}
                    </button>
                    {w.kind !== "view" ? (
                      <Settings
                        kind={w.kind}
                        config={w.config ?? DEFAULTS}
                        onChange={(config) => updateWidget(w.id, { config, title: config.title || w.title })}
                      />
                    ) : null}
                    <button
                      type="button"
                      aria-label="Remove widget"
                      onClick={() => removeWidget(w.id)}
                      className="grid size-6 place-items-center text-ink-3 hover:text-ink"
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                ) : null}
              </div>

              {w.kind === "view" ? (
                w.viewId ? (
                  <EmbeddedDatabaseView viewId={w.viewId} compact />
                ) : (
                  <div className="flex flex-col gap-2 py-2">
                    <p className="text-sm text-ink-3">Pick a table to show in this widget:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {tables.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            void createLinkedView({ hostPageId: page.id, hostBlockId: w.id, databaseId: t.id }).then((r) => {
                              if (!r.ok) return alert(r.error);
                              updateWidget(w.id, { viewId: r.data.viewId, databaseId: t.id, title: t.title });
                              setPickingTableFor(null);
                            });
                          }}
                          className="inline-flex h-8 items-center gap-1.5 rounded-xs border border-line bg-canvas px-2.5 text-sm text-ink-2 hover:border-line-strong hover:text-ink"
                        >
                          <span>{t.iconEmoji ?? "🗃️"}</span>
                          <span>{t.title}</span>
                        </button>
                      ))}
                      {!tables.length ? (
                        <button
                          type="button"
                          onClick={() => setPickingTableFor(w.id)}
                          className="text-xs text-ink-2 underline"
                        >
                          Load tables
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              ) : (
                <ComponentBody kind={w.kind} c={w.config ?? DEFAULTS} />
              )}
            </section>
          ))}
        </div>
      )}
    </article>
  );
}

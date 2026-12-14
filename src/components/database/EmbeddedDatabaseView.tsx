"use client";

/*
 * 4B Embedded view shell for inline tables (`/table`), linked views (`/linked view`), and linked table components.
 * Reuses the database view components (Table, Board, List, Gallery, Calendar, Timeline, Chart) and toolbar
 * popovers while keeping its own saved `database_views` spec independent from the source table's tabs.
 */
import Link from "next/link";
import { useCallback, useEffect, useState, useTransition, type ComponentType } from "react";
import { loadLinkedView, updateLinkedView, type LinkedViewPayload } from "@/server/linked-view-actions";
import { addRowFrom } from "@/server/template-actions";
import { CHANGED_EVENT, tableChanged } from "@/components/editor/components/data";
import { IconArrowUpRight, IconPlus, IconTable } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { atLeast } from "@/lib/access";
import { VIEW_TYPES, type ViewSpec, type ViewType } from "@/lib/views/spec";
import type { ViewProps, ViewState } from "./DatabaseView";
import { FilterEditor } from "./toolbar/FilterEditor";
import { GroupEditor } from "./toolbar/GroupEditor";
import { PropertiesMenu } from "./toolbar/PropertiesMenu";
import { SortEditor } from "./toolbar/SortEditor";
import { TableView } from "./views/TableView";
import { BoardView } from "./views/BoardView";
import { ListView } from "./views/ListView";
import { NumberView } from "./views/NumberView";
import { GalleryView } from "./views/GalleryView";
import { CalendarView } from "./views/CalendarView";
import { TimelineView } from "./views/TimelineView";
import { ChartView } from "./views/ChartView";
import type { TableRow } from "@/server/views";

const VIEW_COMPONENTS: Partial<Record<ViewType, ComponentType<ViewProps>>> = {
  table: TableView,
  board: BoardView,
  list: ListView,
  gallery: GalleryView,
  calendar: CalendarView,
  timeline: TimelineView,
  chart: ChartView,
  number: NumberView,
};

const TYPE_LABEL: Record<ViewType, string> = {
  table: "Table",
  board: "Board",
  list: "List",
  gallery: "Gallery",
  calendar: "Calendar",
  timeline: "Timeline",
  chart: "Chart",
  number: "Number",
};

export function EmbeddedDatabaseView({
  viewId,
  compact = false,
}: {
  viewId: string;
  compact?: boolean;
}) {
  const [payload, setPayload] = useState<LinkedViewPayload | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "denied" | "missing" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [viewState, setViewState] = useState<ViewState | null>(null);
  const [spec, setSpecState] = useState<ViewSpec | null>(null);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [adding, startAdd] = useTransition();

  const reload = useCallback(
    async (specOverride?: Partial<ViewSpec>, nextShown = shown, q = search) => {
      try {
        const res = await loadLinkedView({
          viewId,
          specOverride,
          opts: { shown: nextShown, search: q },
        });
        if (!res.ok) {
          setStatus("error");
          setError(res.error);
          return;
        }
        if (res.data.status === "denied") {
          setStatus("denied");
          return;
        }
        if (res.data.status === "missing") {
          setStatus("missing");
          return;
        }
        setPayload(res.data);
        setSpecState(specOverride ? ({ ...res.data.spec, ...specOverride } as ViewSpec) : res.data.spec);
        setViewState({ props: res.data.props, data: res.data.data });
        setStatus("ready");
      } catch {
        setStatus("error");
        setError("Couldn't load this linked view.");
      }
    },
    [viewId, shown, search],
  );

  useEffect(() => {
    void reload();
    const onChanged = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!payload || !id || id === payload.database.id) void reload();
    };
    window.addEventListener(CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onChanged);
    return () => {
      window.removeEventListener(CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onChanged);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewId]);

  if (status === "loading") return <p className="py-2 text-sm text-ink-3">Loading view…</p>;
  if (status === "denied") return <p className="py-2 text-sm text-ink-3">No access</p>;
  if (status === "missing") return <p className="py-2 text-sm text-ink-3">This linked view no longer exists.</p>;
  if (status === "error" || !payload || !viewState || !spec) {
    return <p className="py-2 text-sm text-off-track-ink">{error ?? "Unable to show this view."}</p>;
  }

  const ro = !atLeast(payload.tableLevel, "edit");
  const specReadOnly = !payload.canSaveView || payload.database.dbLocked;
  const Active = VIEW_COMPONENTS[spec.type] ?? TableView;

  const applySpecPatch = (patch: Partial<ViewSpec>) => {
    const next = { ...spec, ...patch };
    setSpecState(next);
    if (!specReadOnly) {
      void updateLinkedView(viewId, { spec: next }).then((r) => {
        if (!r.ok) alert(r.error);
        void reload(undefined, shown, search);
      });
    } else {
      void reload(next, shown, search);
    }
  };

  const act: ViewProps["act"] = async (f, call) => {
    setViewState((prev) => (prev ? f(prev) : prev));
    const res = await call();
    if (!res.ok) alert(res.error);
    tableChanged(payload.database.id);
    await reload(specReadOnly ? spec : undefined, shown, search);
  };

  const mapRow: ViewProps["mapRow"] = (id, f) => (s) => {
    const fix = (rows: TableRow[]) => rows.map((r) => (r.id === id ? f(r) : r));
    return {
      ...s,
      data: {
        ...s.data,
        groups: s.data.groups.map((g) => ({
          ...g,
          rows: fix(g.rows),
          sub: g.sub?.map((x) => ({ ...x, rows: fix(x.rows) })),
        })),
      },
    };
  };
  const mapProp: ViewProps["mapProp"] = (id, f) => (s) => ({
    ...s,
    props: s.props.map((p) => (p.id === id ? f(p) : p)),
  });

  const newRow = (templateId?: string | null) => {
    if (ro) return;
    startAdd(async () => {
      const res = await addRowFrom(payload.database.id, templateId ? { templateId } : undefined);
      if (!res.ok) alert(res.error);
      tableChanged(payload.database.id);
      await reload(specReadOnly ? spec : undefined, shown, search);
    });
  };

  const loadMore = (path: string, have: number) => {
    const nextShown = { ...shown, [path]: have + spec.loadLimit };
    setShown(nextShown);
    void reload(specReadOnly ? spec : undefined, nextShown, search);
  };

  return (
    <div className={cx("flex flex-col gap-2 rounded-md border border-(--border-hairline) bg-surface/20", compact ? "p-2.5" : "p-3")}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1.5 truncate text-sm font-semibold text-ink">
            {payload.database.iconEmoji ? <span>{payload.database.iconEmoji}</span> : <IconTable size={14} className="text-ink-3" />}
            <span className="truncate">{payload.database.title || "Untitled"}</span>
          </span>
          {!payload.database.isInline ? (
            <Link href={`/p/${payload.database.id}`} className="inline-flex items-center gap-0.5 text-xs text-ink-3 hover:text-ink">
              Open <IconArrowUpRight size={12} />
            </Link>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <select
            aria-label="View layout"
            value={spec.type}
            onChange={(e) => applySpecPatch({ type: e.target.value as ViewType })}
            className="h-7 rounded-xs border border-line bg-canvas px-2 text-xs text-ink-2 outline-none"
          >
            {VIEW_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
          <FilterEditor props={viewState.props} people={payload.people} filter={spec.filter} onChange={(filter) => applySpecPatch({ filter })} />
          <SortEditor props={viewState.props} sorts={spec.sorts} onChange={(sorts) => applySpecPatch({ sorts })} />
          <GroupEditor props={viewState.props} group={spec.group} subGroup={spec.subGroup} onChange={(group, subGroup) => applySpecPatch({ group, subGroup })} />
          <PropertiesMenu props={viewState.props} value={spec.props} onChange={(props) => applySpecPatch({ props })} disabled={specReadOnly} />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              const q = e.target.value;
              setSearch(q);
              void reload(specReadOnly ? spec : undefined, shown, q);
            }}
            placeholder="Filter rows…"
            className="h-7 w-28 rounded-xs border border-line bg-transparent px-2 text-xs text-ink outline-none placeholder:text-ink-3"
          />
          {!ro ? (
            <button
              type="button"
              onClick={() => newRow()}
              disabled={adding}
              className="inline-flex h-7 items-center gap-1 rounded-xs border border-line-strong bg-elevated px-2 text-xs text-ink hover:bg-hover disabled:opacity-45"
            >
              <IconPlus size={12} /> New
            </button>
          ) : null}
        </div>
      </div>

      <Active
        databaseId={payload.database.id}
        spec={spec}
        setSpec={applySpecPatch}
        state={viewState}
        act={act}
        mapRow={mapRow}
        mapProp={mapProp}
        people={payload.people}
        readOnly={ro}
        dbLocked={payload.database.dbLocked}
        specReadOnly={specReadOnly}
        commentCounts={{}}
        newRow={newRow}
        adding={adding}
        loadMore={loadMore}
      />
    </div>
  );
}

"use client";

/*
 * 4B Embedded view shell for inline tables (`/table`), linked views (`/linked view`), and linked table components.
 * Reuses the database view components (Table, Board, List, Gallery, Calendar, Timeline, Chart) and toolbar
 * popovers while keeping its own saved `database_views` spec independent from the source table's tabs.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition, type ComponentType } from "react";
import { claimEmbeddedView, loadLinkedView, updateLinkedView, type LinkedViewPayload } from "@/server/linked-view-actions";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { addRowFrom } from "@/server/template-actions";
import { CHANGED_EVENT, tableChanged, useTableStream } from "@/components/editor/components/data";
import { IconArrowUpRight, IconTable } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { atLeast } from "@/lib/access";
import { layoutPatch, VIEW_TYPES, type ViewSpec, type ViewType } from "@/lib/views/spec";
import { mergeComputed, type ViewProps, type ViewState } from "./DatabaseView";
import { FilterEditor } from "./toolbar/FilterEditor";
import { ViewSettings } from "./toolbar/ViewSettings";
import { NewRowButton } from "./BulkAddDialog";
import { FormsDialog } from "./FormBuilderDialog";
import { updatePageMeta } from "@/server/actions";
import { GroupEditor } from "./toolbar/GroupEditor";
import { PropertiesMenu } from "./toolbar/PropertiesMenu";
import { SortEditor } from "./toolbar/SortEditor";
import { TableView } from "./views/TableView";
import { BoardView } from "./views/BoardView";
import { ListView } from "./views/ListView";
import { NumberView } from "./views/NumberView";
import { WorkloadView } from "./views/WorkloadView";
import { GalleryView } from "./views/GalleryView";
import { CalendarView } from "./views/CalendarView";
import { TimelineView } from "./views/TimelineView";
import { ChartView } from "./views/ChartView";
import type { DateWindow, TableRow } from "@/server/views";

const VIEW_COMPONENTS: Partial<Record<ViewType, ComponentType<ViewProps>>> = {
  table: TableView,
  board: BoardView,
  list: ListView,
  gallery: GalleryView,
  calendar: CalendarView,
  timeline: TimelineView,
  chart: ChartView,
  number: NumberView,
  workload: WorkloadView,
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
  workload: "Workload",
};

export function EmbeddedDatabaseView({
  viewId,
  compact = false,
  claim,
}: {
  viewId: string;
  compact?: boolean;
  /** M3: the block showing it, for an editor; a view owned by another block (a duplicate) is copied first and `onClaimed` gets the copy. */
  claim?: { hostPageId: string; blockId: string; onClaimed: (viewId: string) => void };
}) {
  const [payload, setPayload] = useState<LinkedViewPayload | null>(null);
  useTableStream(payload?.database.id); // 7.2.15: pings fire tableChanged, which reloads this view (below)
  const [status, setStatus] = useState<"loading" | "ready" | "denied" | "missing" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [viewState, setViewState] = useState<ViewState | null>(null);
  const [spec, setSpecState] = useState<ViewSpec | null>(null);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [adding, startAdd] = useTransition();
  const toast = useUndo(4000);
  const fail = (msg: string) => toast.show(msg);
  /** Calendar (M4): the days on screen, sent with every load. */
  const win = useRef<DateWindow | undefined>(undefined);
  const tableIdRef = useRef<string | null>(null);
  /** Reloads with this render's spec, rows shown and search, so a change elsewhere keeps a viewer's unsaved filters. */
  const refresh = useRef<(() => void) | null>(null);
  useEffect(() => {
    tableIdRef.current = payload?.database.id ?? null;
  }, [payload]);

  const reload = useCallback(
    async (specOverride?: Partial<ViewSpec>, nextShown = shown, q = search) => {
      try {
        const res = await loadLinkedView({
          viewId,
          specOverride,
          opts: { shown: nextShown, search: q, window: win.current },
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
    let live = true;
    void (async () => {
      if (claim) {
        const r = await claimEmbeddedView({ viewId, hostPageId: claim.hostPageId, hostBlockId: claim.blockId });
        if (!live) return;
        if (r.ok && r.data.viewId !== viewId) return claim.onClaimed(r.data.viewId); // the block re-renders with its own view
      }
      void reload();
    })();
    const onChanged = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const tableId = tableIdRef.current; // the listener outlives this render's `payload`
      if (!tableId || typeof id !== "string" || id === tableId) (refresh.current ?? reload)();
    };
    window.addEventListener(CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onChanged);
    return () => {
      live = false;
      window.removeEventListener(CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onChanged);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewId]);

  if (status === "loading") return <p className="py-2 text-sm text-ink-3">Loading view…</p>;
  if (status === "denied") return <p className="py-2 text-sm text-ink-3">No access</p>;
  if (status === "missing") return <p className="py-2 text-sm text-ink-3">This linked view no longer exists.</p>;
  if (status === "error" || !payload || !viewState || !spec) {
    return <p className="py-2 text-sm text-danger-ink">{error ?? "Unable to show this view."}</p>;
  }

  const ro = !atLeast(payload.tableLevel, "edit");
  const specReadOnly = !payload.canSaveView || payload.database.dbLocked;
  const Active = VIEW_COMPONENTS[spec.type] ?? TableView;
  refresh.current = () => void reload(specReadOnly ? spec : undefined, shown, search);

  const applySpecPatch = (patch: Partial<ViewSpec>) => {
    const next = { ...spec, ...patch };
    setSpecState(next);
    if (!specReadOnly) {
      void updateLinkedView(viewId, { spec: next }).then((r) => {
        if (!r.ok) fail(r.error);
        void reload(undefined, shown, search);
      });
    } else {
      void reload(next, shown, search);
    }
  };

  const act: ViewProps["act"] = async (f, call) => {
    setViewState((prev) => (prev ? f(prev) : prev));
    const res = await call();
    if (!res.ok) fail(res.error);
    else setViewState((prev) => (prev ? mergeComputed(res)(prev) : prev));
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
      if (!res.ok) fail(res.error);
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
    <div className={cx("flex min-w-0 flex-col gap-2", compact ? "" : "py-1")}>
      <UndoStatus status={toast.status} toast />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-md font-semibold text-ink">
            {payload.database.iconEmoji ? <span>{payload.database.iconEmoji}</span> : <IconTable size={15} className="text-ink-4" />}
            <span className="truncate">{payload.database.title || "Untitled"}</span>
          </span>
          {/* The full page has every tool too: named views (board by status, "Open", "By module"…), forms, templates. */}
          <Link
            href={`/p/${payload.database.id}`}
            title={payload.database.isInline ? "Open as a full page: named views, forms and row templates" : undefined}
            className="inline-flex h-6 items-center gap-0.5 rounded-sm px-1.5 text-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            {payload.database.isInline ? "Open as page" : "Open"} <IconArrowUpRight size={12} />
          </Link>
        </div>
          {!ro ? (
            <NewRowButton
              databaseId={payload.database.id}
              viewId={viewId}
              viewDefaultId={spec.defaultTemplateId ?? null}
              onNew={newRow}
              disabled={adding}
              canManageTemplates={!payload.database.dbLocked}
              onAdded={() => void reload(specReadOnly ? spec : undefined, shown, search)}
            />
          ) : null}
      </div>

      <div className="-mt-1 flex flex-wrap items-end justify-between gap-x-3 border-b border-line">
      {/* Views bar: every layout one click away, so an inline table is plainly more than a grid. */}
      <div role="tablist" aria-label="View layout" className="flex max-w-full items-center gap-0.5 overflow-x-auto">
        {VIEW_TYPES.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={spec.type === t}
            onClick={() => applySpecPatch(layoutPatch(spec, t))}
            className={cx(
              "-mb-px h-8 shrink-0 border-b-2 px-2.5 text-sm transition-colors",
              spec.type === t ? "border-ink font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink",
            )}
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
      </div>
        <div className="flex flex-wrap items-center justify-end gap-1 py-1">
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
            className={cx(fieldClass.replace("w-full ", ""), "h-7 w-32 border-line-input px-2 text-sm")}
          />
          <ViewSettings
            key={viewId}
            name={payload.database.title || "Untitled"}
            spec={spec}
            personal={false}
            saved={false}
            canShare={false}
            props={viewState.props}
            disabled={specReadOnly}
            onRename={(title) =>
              void updatePageMeta(payload.database.id, { title }).then((r) => {
                if (!r.ok) fail(r.error);
                void reload(specReadOnly ? spec : undefined, shown, search);
              })
            }
            onSpec={applySpecPatch}
            onPersonal={() => {}}
            onDuplicate={() => {}}
            onDelete={() => {}}
          />
          {!ro ? <FormsDialog databaseId={payload.database.id} props={viewState.props} readOnly={ro} /> : null}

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
        toast={toast.show}
        readOnly={ro}
        dbLocked={payload.database.dbLocked}
        specReadOnly={specReadOnly}
        commentCounts={{}}
        newRow={newRow}
        adding={adding}
        loadMore={loadMore}
        search={search}
        setWindow={(w) => {
          win.current = w;
          void reload(specReadOnly ? spec : undefined, shown, search);
        }}
      />
    </div>
  );
}

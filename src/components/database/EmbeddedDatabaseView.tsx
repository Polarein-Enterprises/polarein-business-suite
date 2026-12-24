"use client";

/*
 * Embedded view shell for inline databases (`/table`), linked views (`/linked view`), and linked table components.
 * Reuses the database view components (Table, Board, List, Gallery, Calendar, Timeline, Chart) and toolbar popovers.
 * An inline database shows the database's own views: the tabs of its full page, edited in either place (Notion's model).
 * A linked view has views of its own over the database, and says so in its header.
 */
import { UpdatingNote } from "./UpdatingNote";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { wroteLocally } from "@/lib/local-writes";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition, type ComponentType } from "react";
import { addBlockView, claimEmbeddedView, deleteBlockView, duplicateBlockView, loadLinkedView, updateLinkedView, type LinkedViewPayload } from "@/server/linked-view-actions";
import { moveView } from "@/server/view-actions";
import { setDatabaseDescription } from "@/server/database-actions";
import { updatePageOptions } from "@/server/page-tools";
import { Popover as RP } from "radix-ui";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { addRowFrom } from "@/server/template-actions";
import { filterDefaults } from "@/lib/row-templates";
import { CHANGED_EVENT, tableChanged, useTableStream } from "@/components/editor/components/data";
import { IconButton } from "@/components/ui/Button";
import { IconArrowUpRight, IconMore, IconTable } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { atLeast } from "@/lib/access";
import { usePageMode } from "@/components/page/PageMode";
import { readViewSpec, type ViewSpec, type ViewType } from "@/lib/views/spec";
import { sharedChanged, splitViewPatch } from "@/lib/views/draft";
import { mergeComputed, ViewTabs, type ViewProps, type ViewState } from "./DatabaseView";
import { popClass } from "./toolbar/styles";
import { FilterEditor } from "./toolbar/FilterEditor";
import { PhoneLayout } from "./toolbar/PhoneLayout";
import { ViewNotices } from "./toolbar/ViewNotices";
import { usePhoneList } from "./views/usePhoneList";
import { ViewSettings } from "./toolbar/ViewSettings";
import { NewRowButton } from "./BulkAddDialog";
import { FormsDialog } from "./FormBuilderDialog";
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

/**
 * The block's own width, not the window's: below FOLD the rarer tools go into a ⋯ menu. Tabs and tools share one row
 * only when the block is 1100px or wider, as on the full page; that is a container query on the block (below), so the
 * layout never waits for the measured width.
 */
const FOLD = 900;

export function EmbeddedDatabaseView({
  viewId: shownId,
  databaseId,
  compact = false,
  claim,
  onSwitch,
}: {
  /** An inline database block: the database to show; `viewId` is only the tab it last showed (the first one if that is gone). */
  databaseId?: string;
  /** The view the block shows. Picking another tab changes it locally and tells the block (`onSwitch`), which remembers it. */
  viewId: string;
  compact?: boolean;
  onSwitch?: (viewId: string) => void;
  /** M3: the block showing it, for an editor; a view owned by another block (a duplicate) is copied first and `onClaimed` gets the copy. */
  claim?: { hostPageId: string; blockId: string; onClaimed: (viewId: string) => void };
}) {
  const t = useTranslations("database.embedded");
  const router = useRouter();
  const [viewId, setViewId] = useState(shownId);
  /** The tab on screen now: a load that answers after a tab switch must not overwrite the new tab's spec or rows. */
  const viewIdNow = useRef(viewId);
  viewIdNow.current = viewId;
  const { editing } = usePageMode();
  useEffect(() => setViewId(shownId), [shownId]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [payload, setPayload] = useState<LinkedViewPayload | null>(null);
  useTableStream(payload?.database.id); // 7.2.15: pings fire tableChanged, which reloads this view (below)
  const [status, setStatus] = useState<"loading" | "ready" | "denied" | "missing" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [viewState, setViewState] = useState<ViewState | null>(null);
  const [spec, setSpecState] = useState<ViewSpec | null>(null);
  /** Set only when this person changed something on the tab shown: only then is the screen's view sent with a reload.
   * `base`: the saved view the change started from, so Save can tell that someone else saved meanwhile. */
  const [mine, setMine] = useState<{ viewId: string; base?: ViewSpec } | null>(null);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [search, setSearch] = useState("");
  const [descDraft, setDescDraft] = useState<string | null>(null);
  const [showDescOverride, setShowDescOverride] = useState<boolean | null>(null);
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

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [payload === null]);

  const phoneList = usePhoneList(viewId || databaseId || "");

  const reload = useCallback(
    async (specOverride?: Partial<ViewSpec>, nextShown = shown, q = search) => {
      try {
        const res = await loadLinkedView({
          viewId: viewId || undefined,
          databaseId,
          specOverride,
          opts: { shown: nextShown, search: q, window: win.current },
        });
        if (viewIdNow.current !== viewId) return;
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
        if (res.data.viewId !== viewId) {
          setViewId(res.data.viewId); // the remembered tab was deleted elsewhere: the block moves to the database's first view
          onSwitch?.(res.data.viewId);
        }
        setPayload(res.data);
        setSpecState(specOverride ? readViewSpec({ ...res.data.spec, ...specOverride }, res.data.props) : res.data.spec);
        setViewState({ props: res.data.props, data: res.data.data });
        setStatus("ready");
      } catch {
        setStatus("error");
        setError(t("loadError"));
      }
    },
    [viewId, databaseId, shown, search],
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

  if (status === "loading") return <p className="py-2 text-sm text-ink-3">{t("loading")}</p>;
  if (status === "denied") return <p className="py-2 text-sm text-ink-3">{t("noAccess")}</p>;
  if (status === "missing") return <p className="py-2 text-sm text-ink-3">{t("gone")}</p>;
  const showDesc = showDescOverride ?? payload?.database.showDescription ?? true;
  if (status === "error" || !payload || !viewState || !spec) {
    return <p className="py-2 text-sm text-danger-ink">{error ?? t("unable")}</p>;
  }

  const lvlRo = !atLeast(payload.tableLevel, "edit");
  const ro = lvlRo || !editing; // Present: read-only, and Filter/Sort stay temporary (PageMode.tsx)
  const specReadOnly = !editing || !payload.canSaveView || payload.database.dbLocked;
  const asList = spec.type === "table" && phoneList.list;
  const Active = asList ? ListView : (VIEW_COMPONENTS[spec.type] ?? TableView);
  const active = payload.tabs.find((tab) => tab.id === viewId) ?? payload.tabs[0];
  // TB-3 logic 11: what is on screen but not saved (or, for someone who can't save, never will be).
  const changedHere = mine?.viewId === viewId;
  const unsaved = changedHere && sharedChanged(active.spec, spec);
  const override = changedHere ? spec : undefined;
  refresh.current = () => void reload(override, shown, search);

  const applySpecPatch = (patch: Partial<ViewSpec>) => {
    if (payload.viewId !== viewId) return; // the tab just changed and `spec` is still the old tab's: never save it into the new one
    const { next, save } = specReadOnly ? { next: { ...spec, ...patch }, save: null } : splitViewPatch(active.spec, spec, patch);
    setSpecState(next);
    const dirty = sharedChanged(save ?? active.spec, next);
    setMine(specReadOnly || dirty ? { viewId, base: changedHere ? mine.base : active.spec } : null);
    if (!save) return void reload(specReadOnly || dirty ? next : undefined, shown, search);
    void updateLinkedView(viewId, { spec: save, base: active.spec }).then((r) => {
      if (!r.ok) fail(r.error);
      void reload(dirty ? next : undefined, shown, search);
    });
  };
  const maySave = !specReadOnly && payload.canSaveShared;
  const saveDraft = () =>
    // Cleaned first: a column deleted since the draft began must not block the save (stored conditions on it stay).
    void updateLinkedView(viewId, { spec: readViewSpec(spec, viewState.props), base: mine?.base ?? active.spec }).then(async (r) => {
      if (r.ok) {
        setMine(null);
        return reload(undefined, shown, search);
      }
      fail(r.error);
      // Someone else saved meanwhile: keep the draft over their version, so Save again is a choice made knowing it.
      setMine({ viewId });
      await reload(spec, shown, search);
    });
  const removeBroken = () =>
    void updateLinkedView(viewId, { spec: active.spec, base: active.spec, dropBroken: true }).then((r) => (r.ok ? reload(override, shown, search) : fail(r.error)));

  const act: ViewProps["act"] = async (f, call) => {
    setViewState((prev) => (prev ? f(prev) : prev));
    const res = await call();
    if (res.ok ? (res as { data?: { local?: boolean } }).data?.local : (res as { local?: boolean }).local) wroteLocally(() => router.refresh());
    if (!res.ok) fail(res.error);
    else setViewState((prev) => (prev ? mergeComputed(res)(prev) : prev));
    tableChanged(payload.database.id);
    await reload(override, shown, search);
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

  const newRow = (templateId?: string | null, values?: Record<string, unknown>) => {
    if (ro) return;
    startAdd(async () => {
      const res = await addRowFrom(payload.database.id, { templateId: templateId || undefined, values: { ...filterDefaults(spec.filter, payload.props), ...values } });
      if (!res.ok) fail(res.error);
      tableChanged(payload.database.id);
      await reload(override, shown, search);
    });
  };

  const loadMore = (path: string, have: number) => {
    const nextShown = { ...shown, [path]: have + spec.loadLimit };
    setShown(nextShown);
    void reload(override, nextShown, search);
  };

  const switchTo = (id: string | null) => {
    if (!id || id === viewId) return;
    setShown({});
    setSearch("");
    setMine(null);
    setViewId(id);
    onSwitch?.(id);
  };
  const viewCall = (call: Promise<{ ok: true; data: string } | { ok: false; error: string }>, then: (id: string) => void) =>
    void call.then((r) => (r.ok ? then(r.data) : fail(r.error)));
  const canEditViews = !specReadOnly;

  const tools = (
    <>
      <FilterEditor partHidden={active.hiddenFilter} props={viewState.props} people={payload.people} filter={spec.filter} onChange={(filter) => applySpecPatch({ filter })} />
      <SortEditor props={viewState.props} sorts={spec.sorts} onChange={(sorts) => applySpecPatch({ sorts })} />
    </>
  );
  const more = (
    <>
      <GroupEditor props={viewState.props} group={spec.group} subGroup={spec.subGroup} onChange={(group, subGroup) => applySpecPatch({ group, subGroup })} />
      <PropertiesMenu props={viewState.props} value={spec.props} onChange={(props) => applySpecPatch({ props })} disabled={specReadOnly} />
      <input
        type="search"
        value={search}
        onChange={(e) => {
          const q = e.target.value;
          setSearch(q);
          void reload(override, shown, q);
        }}
        placeholder={t("filterPlaceholder")}
        aria-label={t("filter")}
        className={cx(fieldClass.replace("w-full ", ""), "h-7 w-32 border-line-input px-2 text-sm")}
      />
      <span data-edit-only className="inline-flex">
      <ViewSettings
        key={viewId}
        name={viewState && payload.viewName}
        spec={spec}
        personal={false}
        saved={canEditViews && payload.tabs.length > 0}
        canShare={false}
        props={viewState.props}
        people={payload.people}
        disabled={specReadOnly}
        showDescription={showDesc}
        onShowDescription={
          lvlRo || payload.linked
            ? undefined
            : (on) => {
                setShowDescOverride(on);
                void updatePageOptions(payload.database.id, { showDescription: on }).then((r) => !r.ok && (setShowDescOverride(null), fail(r.error)));
              }
        }
        onRename={(name) => void updateLinkedView(viewId, { name }).then((r) => (r.ok ? reload(undefined, shown, search) : fail(r.error)))}
        onSpec={applySpecPatch}
        onPersonal={() => {}}
      />
      </span>
      {!lvlRo ? <span data-edit-only className="inline-flex"><FormsDialog databaseId={payload.database.id} props={viewState.props} readOnly={ro} /></span> : null}
    </>
  );
  const newButton = !lvlRo ? (
    <span data-edit-only className="inline-flex">
    <NewRowButton
      databaseId={payload.database.id}
      viewId={viewId}
      viewDefaultId={spec.defaultTemplateId ?? null}
      onNew={newRow}
      disabled={adding}
      canManageTemplates={!payload.database.dbLocked}
      onAdded={() => void reload(override, shown, search)}
    />
    </span>
  ) : null;
  const canDescribe = !lvlRo && !payload.linked && editing;
  const description = descDraft ?? payload.database.description;
  // One line under the title; Present shows it only when there is one. The gear's "Show description" hides it.
  const descriptionLine =
    showDesc && (canDescribe || description) ? (
      canDescribe ? (
        <input
          value={description}
          maxLength={300}
          onChange={(e) => setDescDraft(e.target.value)}
          onBlur={() => {
            if (descDraft === null || descDraft.trim() === payload.database.description) return setDescDraft(null);
            void setDatabaseDescription(payload.database.id, descDraft).then((r) => (r.ok ? reload(undefined, shown, search) : fail(r.error))).finally(() => setDescDraft(null));
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          placeholder={t("addDescription")}
          aria-label={t("description")}
          className="w-full bg-transparent text-sm text-ink-2 outline-none max-sm:min-h-11 placeholder:text-ink-4"
        />
      ) : (
        <p className="text-sm text-ink-2">{description}</p>
      )
    ) : null;
  const narrow = width < FOLD;
  const tabs = payload.tabs;

  return (
    <div ref={box} className={cx("@container flex min-w-0 flex-col gap-1", compact ? "" : "py-1")}>
      <UndoStatus status={toast.status} toast />
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-md font-semibold text-ink">
          {payload.linked ? <IconArrowUpRight size={14} className="shrink-0 text-ink-3" /> : payload.database.iconEmoji ? <span>{payload.database.iconEmoji}</span> : <IconTable size={15} className="text-ink-4" />}
          <span className="truncate">{payload.database.title || t("untitled")}</span>
        </span>
        {payload.linked ? (
          <span title={t("linkedTitle")} className="shrink-0 rounded-xs bg-hover px-1.5 py-0.5 text-xs text-ink-3">
            {t("linked")}
          </span>
        ) : null}
        {/* The full page is the same database: the same views, plus forms, templates and sharing. */}
        <Link
          href={`/p/${payload.database.id}`}
          title={payload.linked ? t("openSourceTitle") : payload.database.isInline ? t("openPageTitle") : undefined}
          className="inline-flex h-6 items-center gap-0.5 rounded-sm px-1.5 text-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          {payload.linked ? t("openSource") : payload.database.isInline ? t("openPage") : t("open")} <IconArrowUpRight size={12} />
        </Link>
      </div>
      {descriptionLine}
      {payload.updating ? <UpdatingNote tableId={payload.database.id} update={payload.updating} canRetry={atLeast(payload.tableLevel, "edit")} className="text-ink-3" /> : null}

      {/* 1100px or wider: one header row, like the full page (view tabs left, tools right). Narrower: tabs on top, tools in their own strip that scrolls sideways if it must, the rarer tools in ⋯. */}
      <div className="flex min-w-0 flex-col border-b border-line @min-[1100px]:flex-row @min-[1100px]:items-center @min-[1100px]:gap-x-2">
        <div className="min-w-0 @min-[1100px]:flex-1 [&_[role=tablist]]:flex-nowrap [&_[role=tablist]]:overflow-x-auto">
          <ViewTabs
            views={tabs}
            active={active}
            canEdit={canEditViews}
            allowPersonal={false}
            onPick={switchTo}
            onMove={(list, id, to) => {
              if (id) void moveView(id, list[to - 1]?.id ?? null, list[to + 1]?.id ?? null).then(() => reload(undefined, shown, search));
            }}
            onCreate={(type, _personal, name) => viewCall(addBlockView(viewId, { type, name: name || TYPE_LABEL[type] }), switchTo)}
            onRename={(id, name) => void updateLinkedView(id, { name }).then((r) => (r.ok ? reload(undefined, shown, search) : fail(r.error)))}
            onDuplicate={(id) => viewCall(duplicateBlockView(id), switchTo)}
            onDelete={(id) => viewCall(deleteBlockView(id), (next) => (id === viewId ? switchTo(next) : void reload(undefined, shown, search)))}
          />
        </div>
        <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain py-1 @min-[1100px]:shrink-0 @min-[1100px]:overflow-visible [&>*]:shrink-0 [&>:first-child]:ml-auto">
          {tools}
          {narrow ? (
            <RP.Root>
              <RP.Trigger asChild>
                <IconButton label={t("more")} icon={<IconMore size={15} />} size="sm" />
              </RP.Trigger>
              <RP.Portal>
                <RP.Content align="end" sideOffset={4} collisionPadding={12} className={cx(popClass, "flex-row flex-wrap items-center gap-1")}>
                  {more}
                </RP.Content>
              </RP.Portal>
            </RP.Root>
          ) : (
            more
          )}
          {newButton}
        </div>
      </div>

      <ViewNotices
        blocked={active.clientsSeeNothing}
        unsaved={unsaved}
        onReset={() => (setMine(null), setSpecState(active.spec), void reload(undefined, shown, search))}
        onSave={maySave ? saveDraft : undefined}
        broken={active.broken}
        onRemoveBroken={maySave ? removeBroken : undefined}
      />
      {spec.type === "table" && phoneList.phone ? <PhoneLayout list={asList} onGrid={phoneList.setGrid} /> : null}

      <Active
        {...(asList ? { phoneTable: true } : null)}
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
          void reload(override, shown, search);
        }}
      />
    </div>
  );
}

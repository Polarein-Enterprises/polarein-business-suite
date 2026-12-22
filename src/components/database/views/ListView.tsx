"use client";

/*
 * 7.2 list view (TB-3, TB-16): one line per row, the title on the left and the view's visible properties after
 * it, at the list row height (--row-list). Groups show as headers with their counts and collapse; each group
 * shows the view's load limit with "Load more". A row opens per the view's "open in" (cards.tsx).
 */
import { useTranslations } from "next-intl";
import { Fragment, useMemo } from "react";
import type { TableRow } from "@/server/views";
import { ALL, groupPath } from "@/lib/views/apply";
import { visibleProps, type GroupBy } from "@/lib/views/spec";
import { IconChevronDown, IconChevronRight, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { OptionChip } from "../cells";
import type { ViewProps, ViewState } from "../DatabaseView";
import { CardFields, LayoutMenu, RowLink, useRowOpen, ViewBar } from "./cards";
import { BulkBar, selectOnClick, useCardMenu, useRowSelection } from "./BulkBar";
import { groupLabel } from "./labels";

type Group = ViewState["data"]["groups"][number];

export function ListView(v: ViewProps) {
  const t = useTranslations("databaseViews");
  const { spec, setSpec, state, people, readOnly: ro, specReadOnly, newRow, adding, loadMore } = v;
  const { link, peek } = useRowOpen(v);
  const fields = visibleProps(spec, state.props).filter((p) => p.type !== "title");
  const groups = state.data.groups;
  const grouped = !(groups.length === 1 && groups[0].key === ALL);
  const rowOrder = useMemo(() => groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]).map((r) => r.id), [groups]);
  const rowSel = useRowSelection(rowOrder);
  const cardMenu = useCardMenu(rowSel, !ro);

  const rowEl = (r: TableRow, i: number) => (
    <li
      key={r.id}
      style={{ "--i": i } as React.CSSProperties}
      {...selectOnClick(rowSel, r.id, !ro)}
      onContextMenu={(e) => cardMenu.onMenu(e, r.id)}
      className={cx("enter relative flex min-h-(--row-list) items-center gap-4 border-b border-(--row-line) px-2 transition-colors hover:bg-hover", rowSel.has(r.id) && "bg-accent-soft")}
    >
      <RowLink row={r} link={link(r)} className="shrink-0 truncate text-base font-medium sm:max-w-[50%]" />
      <span className="ml-auto flex min-w-0 justify-end">
        <CardFields row={r} props={fields} people={people} inline />
      </span>
    </li>
  );
  const more = (g: Group, path: string) =>
    g.count > g.rows.length ? (
      <li>
        <button type="button" onClick={() => loadMore(path, g.rows.length)} className="num flex h-9 w-full items-center gap-2 px-2 text-left text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          <IconChevronDown size={14} /> {t("loadMore")} <span>{t("moreCount", { count: g.count - g.rows.length })}</span>
        </button>
      </li>
    ) : null;
  const toggle = (which: "group" | "subGroup", key: string) => {
    const g = spec[which];
    if (!g || specReadOnly) return;
    setSpec({ [which]: { ...g, collapsed: g.collapsed.includes(key) ? g.collapsed.filter((k) => k !== key) : [...g.collapsed, key] } as GroupBy });
  };
  const header = (g: Group, by: GroupBy, which: "group" | "subGroup", depth: number) => {
    const option = state.props.find((p) => p.id === by.propId)?.options.find((o) => o.id === g.key);
    const open = !by.collapsed.includes(g.key);
    return (
      <li className="border-b border-(--row-line) pt-2">
        <button type="button" aria-expanded={open} onClick={() => toggle(which, g.key)} className={cx("my-1 flex h-8 items-center gap-2 rounded-sm px-2 text-left text-sm font-semibold text-ink transition-colors hover:bg-hover", depth && "ml-6")}>
          <span className="text-ink-3">{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>
          {option ? <OptionChip option={option} /> : <span className="truncate">{groupLabel(t, g, state.props.find((p) => p.id === by.propId), by.bucket)}</span>}
          <span className="num font-normal text-ink-3">{g.count}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="flex flex-col" {...rowSel.selectAllKeys}>
      <ViewBar>
        <LayoutMenu spec={spec} setSpec={setSpec} props={state.props} disabled={specReadOnly} cards={false} />
      </ViewBar>
      <ul className="flex flex-col border-t border-line">
        {grouped
          ? groups.map((g) => (
              <Fragment key={g.key}>
                {header(g, spec.group!, "group", 0)}
                {spec.group!.collapsed.includes(g.key)
                  ? null
                  : g.sub
                    ? g.sub.map((s) => (
                        <Fragment key={s.key}>
                          {header(s, spec.subGroup!, "subGroup", 1)}
                          {spec.subGroup!.collapsed.includes(s.key) ? null : (
                            <>
                              {s.rows.map(rowEl)}
                              {more(s, groupPath(g.key, s.key))}
                            </>
                          )}
                        </Fragment>
                      ))
                    : (
                        <>
                          {g.rows.map(rowEl)}
                          {more(g, g.key)}
                        </>
                      )}
              </Fragment>
            ))
          : (
              <>
                {groups[0].rows.map(rowEl)}
                {more(groups[0], ALL)}
              </>
            )}
        {ro ? null : (
          <li>
            <button type="button" onClick={() => newRow()} disabled={adding} className="flex h-9 w-full items-center gap-2 px-2 text-left text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-45">
              <IconPlus size={14} /> {t("new")}
            </button>
          </li>
        )}
      </ul>
      {peek}
      <BulkBar v={v} sel={rowSel} menu={cardMenu} />
    </div>
  );
}

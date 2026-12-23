"use client";

/*
 * 7.2 list view (TB-3, TB-16): one line per row, the title on the left and the view's visible properties after
 * it, at the list row height (--row-list). Groups show as headers with their counts and collapse; each group
 * shows the view's load limit with "Load more". A row opens per the view's "open in" (cards.tsx).
 */
import { useTranslations } from "next-intl";
import { Fragment, useMemo, useState } from "react";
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
import { NestRow, OutsideParent, SubItemGrip, useNesting } from "./SubItems";
import { parentItemProp } from "@/lib/views/apply";
import { orderSubItems, type SubItem } from "@/lib/views/sub-items";

type Group = ViewState["data"]["groups"][number];

/** `phoneTable`: a table view on a phone (TB-3 logic 8): title, the first two visible fields, and the row opens as a page. */
export function ListView(v: ViewProps & { phoneTable?: boolean }) {
  const t = useTranslations("databaseViews");
  const { spec, setSpec, state, people, readOnly: ro, specReadOnly, newRow, adding, loadMore, phoneTable } = v;
  const { link, peek } = useRowOpen(phoneTable ? { ...v, spec: { ...spec, openIn: "full" } } : v);
  const all = visibleProps(spec, state.props).filter((p) => p.type !== "title");
  const fields = phoneTable ? all.slice(0, 2) : all;
  const groups = state.data.groups;
  const grouped = !(groups.length === 1 && groups[0].key === ALL);
  const rowOrder = useMemo(() => groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]).map((r) => r.id), [groups]);
  const rowSel = useRowSelection(rowOrder);
  const cardMenu = useCardMenu(rowSel, !ro);

  // TB-17: sub-items indent under their parent, with the same expand arrow and grip as the table.
  const parentProp = parentItemProp(state.props, v.databaseId);
  const nest = useNesting(v, parentProp?.id, (text) => v.toast?.(text));
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const fold = (id: string) => setClosed((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));
  const listed = (rows: TableRow[]) => orderSubItems(rows, parentProp?.id, spec.subItems, closed).map(rowEl);

  const rowEl = ({ row: r, depth, hasChildren, outside }: SubItem<TableRow>, i: number) => (
    <NestRow
      as="li"
      nest={nest}
      row={r}
      key={r.id}
      style={{ "--i": i, ...(depth ? { paddingLeft: 8 + depth * 18 } : {}) } as React.CSSProperties}
      {...selectOnClick(rowSel, r.id, !ro)}
      onContextMenu={(e) => cardMenu.onMenu(e, r.id)}
      className={cx("enter relative flex min-h-(--row-list) border-b border-(--row-line) px-2 transition-colors hover:bg-hover", phoneTable ? "min-h-11 flex-col justify-center gap-0.5 py-1.5" : "items-center gap-4", rowSel.has(r.id) && "bg-accent-soft")}
    >
      {parentProp ? (
        <span className={cx("flex min-w-0 items-center gap-1 sm:max-w-[50%]", !phoneTable && "shrink-0")}>
          {hasChildren && spec.subItems !== "top" && spec.subItems !== "flat" ? (
            // Above the title link, which covers the whole line.
            <button type="button" aria-expanded={!closed.has(r.id)} aria-label={closed.has(r.id) ? t("table.expandSub") : t("table.collapseSub")} onClick={() => fold(r.id)} className="relative z-10 grid size-5 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink max-sm:size-11">
              {closed.has(r.id) ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
            </button>
          ) : null}
          <RowLink row={r} link={link(r)} className="min-w-0 truncate text-base font-medium" />
          {outside ? <OutsideParent title={outside} /> : null}
          {nest ? <SubItemGrip nest={nest} row={r} className="relative z-10 ml-auto" /> : null}
        </span>
      ) : (
        <RowLink row={r} link={link(r)} className={cx("truncate text-base font-medium sm:max-w-[50%]", !phoneTable && "shrink-0")} />
      )}
      <span className={cx("flex min-w-0", !phoneTable && "ml-auto justify-end")}>
        <CardFields row={r} props={fields} people={people} inline />
      </span>
    </NestRow>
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
      {phoneTable ? null : (
        <ViewBar>
          <LayoutMenu spec={spec} setSpec={setSpec} props={state.props} disabled={specReadOnly} cards={false} />
        </ViewBar>
      )}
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
                              {listed(s.rows)}
                              {more(s, groupPath(g.key, s.key))}
                            </>
                          )}
                        </Fragment>
                      ))
                    : (
                        <>
                          {listed(g.rows)}
                          {more(g, g.key)}
                        </>
                      )}
              </Fragment>
            ))
          : (
              <>
                {listed(groups[0].rows)}
                {more(groups[0], ALL)}
              </>
            )}
        {ro ? null : (
          <li>
            <button type="button" onClick={() => newRow()} disabled={adding} className={cx("flex h-9 w-full items-center gap-2 px-2 text-left text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-45", phoneTable && "h-11")}>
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

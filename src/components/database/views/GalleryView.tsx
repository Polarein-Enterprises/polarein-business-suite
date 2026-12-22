"use client";

/*
 * 7.2 gallery view (TB-3, PBS-7.2.16): rows as cards in a grid, each with a preview (the row page's cover or an
 * image from a files property), its title and the view's visible properties. Card size sets the column width
 * and the preview height; "fit" shows the whole image. Groups show as sections. A card opens per the view's
 * "open in" (cards.tsx).
 */
import { useTranslations } from "next-intl";
import type { TableRow } from "@/server/views";
import { ALL } from "@/lib/views/apply";
import { visibleProps } from "@/lib/views/spec";
import { IconChevronDown, IconPlus } from "@/components/ui/icons";
import { OptionChip } from "../cells";
import type { ViewProps, ViewState } from "../DatabaseView";
import { CardFields, CardPreview, cardOf, LayoutMenu, RowLink, useRowOpen, ViewBar } from "./cards";
import { groupLabel } from "./labels";

type Group = ViewState["data"]["groups"][number];
const MIN_W = { s: "12rem", m: "16rem", l: "22rem" } as const;

export function GalleryView(v: ViewProps) {
  const t = useTranslations("databaseViews");
  const { spec, setSpec, state, people, readOnly: ro, specReadOnly, newRow, adding, loadMore } = v;
  const { link, peek } = useRowOpen(v);
  const card = cardOf(spec);
  const fields = visibleProps(spec, state.props).filter((p) => p.type !== "title");
  const groups = state.data.groups;
  const grouped = !(groups.length === 1 && groups[0].key === ALL);
  const groupProp = spec.group ? state.props.find((p) => p.id === spec.group!.propId) : undefined;

  const cardEl = (r: TableRow, i: number) => (
    <li key={r.id} style={{ "--i": i } as React.CSSProperties} className="enter relative flex min-w-0 flex-col overflow-hidden rounded-md border border-line bg-surface-raised lift">
      <CardPreview row={r} card={card} props={state.props} />
      <div className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
        <RowLink row={r} link={link(r)} className="truncate text-base font-medium" />
        <CardFields row={r} props={fields} people={people} />
      </div>
    </li>
  );
  // Sub-groups show flat inside their group, like the board. ponytail: nested gallery sections if anyone asks.
  const rowsOf = (g: Group) => (g.sub ? g.sub.flatMap((s) => s.rows) : g.rows);
  const grid = (g: Group, last: boolean) => (
    <>
      <ul className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${MIN_W[card.size]}, 100%), 1fr))` }}>
        {rowsOf(g).map(cardEl)}
        {last && !ro ? (
          <li>
            <button
              type="button"
              onClick={() => newRow()}
              disabled={adding}
              className="flex size-full min-h-20 items-center justify-center gap-2 rounded-md border border-dashed border-line text-sm text-ink-3 transition-colors hover:border-line-strong hover:bg-hover hover:text-ink disabled:opacity-45"
            >
              <IconPlus size={14} /> {t("new")}
            </button>
          </li>
        ) : null}
      </ul>
      {!g.sub && g.count > g.rows.length ? (
        <button type="button" onClick={() => loadMore(g.key, g.rows.length)} className="num flex h-8 w-fit items-center gap-2 rounded-sm px-2 text-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconChevronDown size={14} /> {t("loadMore")} <span>{t("moreCount", { count: g.count - g.rows.length })}</span>
        </button>
      ) : null}
    </>
  );

  return (
    <div className="flex flex-col gap-2">
      <ViewBar>
        <LayoutMenu spec={spec} setSpec={setSpec} props={state.props} disabled={specReadOnly} cards />
      </ViewBar>
      {grouped
        ? groups.map((g, i) => (
            <section key={g.key} aria-label={groupLabel(t, g, groupProp, spec.group?.bucket)} className="flex flex-col gap-2 pb-4">
              <h3 className="flex h-8 items-center gap-2">
                {groupProp?.options.find((o) => o.id === g.key) ? <OptionChip option={groupProp.options.find((o) => o.id === g.key)!} /> : <span className="text-sm font-semibold text-ink">{groupLabel(t, g, groupProp, spec.group?.bucket)}</span>}
                <span className="num text-sm text-ink-3">{g.count}</span>
              </h3>
              {grid(g, i === groups.length - 1)}
            </section>
          ))
        : grid(groups[0], true)}
      {peek}
    </div>
  );
}

"use client";

/*
 * Shared by the board, list and gallery views (workspace-plan 3A): how a row opens (side peek, centre or full page,
 * per view), the card's preview and properties, and the layout menu that sets them (spec.openIn, spec.card).
 * A card's title is a link stretched over the whole card, so a card opens like a page, Cmd+click opens a new tab,
 * Enter follows the view's "open in", and Space peeks. Empty values stay off cards, as in Notion.
 */
import { useUserLocale } from "@/i18n/user-locale";
import { PropGlyph } from "../PropLabel";
import { Popover as RP } from "radix-ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState, type ReactNode } from "react";
import { updatePageMeta } from "@/server/actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { textOf, TIME_ZONE, valueOf } from "@/lib/props/registry";
import { galleryCover } from "@/lib/page-options";
import { hideProp, type ViewSpec } from "@/lib/views/spec";
import { IconButton } from "@/components/ui/Button";
import { IconSliders } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { OptionChip, type Person } from "../cells";
import { RowPeek } from "../RowPeek";
import { AddColumn, addPropRow } from "../AddPropertyPopup";
import { checkClass, popClass, selectClass } from "../toolbar/styles";

import type { ViewProps, ViewState } from "../DatabaseView";

export type Card = NonNullable<ViewSpec["card"]>;
/** A board starts without previews; a gallery shows each row's cover. */
export const cardOf = (spec: ViewSpec): Card => spec.card ?? { preview: spec.type === "gallery" ? "cover" : "none", size: "m", fit: false };

export const allRows = (s: ViewState) => s.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]);

/* ---------- opening a row ---------- */


/**
 * How a view's rows open. `link(row)` goes on each row's title link; `peek` is the open sheet or dialog (render
 * it once). The peek keeps the last copy of its row, so it stays open if an edit moves the row out of the view.
 */
export function useRowOpen(v: Pick<ViewProps, "spec" | "state" | "act" | "mapRow" | "people" | "readOnly"> & Partial<Pick<ViewProps, "databaseId" | "dbLocked" | "setSpec" | "specReadOnly">>) {
  const t = useTranslations("databaseViews");
  const [open, setOpen] = useState<{ row: TableRow; mode: "side" | "center" } | null>(null);
  const live = open ? (allRows(v.state).find((r) => r.id === open.row.id) ?? open.row) : null;
  const link = (row: TableRow) => ({
    href: `/p/${row.id}`,
    onClick: (e: React.MouseEvent) => {
      if (v.spec.openIn === "full" || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      setOpen({ row, mode: v.spec.openIn === "center" ? "center" : "side" });
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== " ") return;
      e.preventDefault();
      setOpen({ row, mode: v.spec.openIn === "center" ? "center" : "side" });
    },
  });
  const peek =
    open && live ? (
      <RowPeek
        row={live}
        props={v.state.props}
        people={v.people}
        mode={open.mode}
        readOnly={v.readOnly}
        onTitle={(title) => v.act(v.mapRow(live.id, (x) => ({ ...x, title })), () => updatePageMeta(live.id, { title }, true))}
        onClose={() => setOpen(null)}
        onHideProp={v.setSpec && !v.specReadOnly ? (id) => v.setSpec!({ props: hideProp(v.spec.props, id) }) : undefined}
        rows={allRows(v.state)}
        total={v.state.data.total}
        onNav={(row) => setOpen({ row, mode: open.mode })}
        onMode={(mode) => setOpen({ row: live, mode })}
        addProp={
          v.databaseId && !v.readOnly && !v.dbLocked ? (
            <AddColumn label={t("card.addProperty")} props={v.state.props} onAdd={(name, type, hint) => addPropRow(v.act, v.databaseId!, name, type, hint)} />
          ) : undefined
        }
      />
    ) : null;
  const openRow = (row: TableRow) => setOpen({ row, mode: v.spec.openIn === "center" ? "center" : "side" });
  return { link, peek, openRow };
}

/** A title link stretched over its card (`relative` on the card). Children of the card that must stay clickable sit above it (`relative z-10`). */
export function RowLink({ row, link, className, children }: { row: TableRow; link: ReturnType<ReturnType<typeof useRowOpen>["link"]>; className?: string; children?: ReactNode }) {
  const t = useTranslations("databaseViews");
  return (
    <Link
      {...link}
      data-item-link=""
      draggable={false}
      className={cx(
        "min-w-0 outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-(--accent-mark)",
        className,
      )}
    >
      {row.iconEmoji ? <span className="mr-1.5">{row.iconEmoji}</span> : null}
      <span className={row.title ? "text-ink" : "text-ink-3"}>{row.title || t("untitled")}</span>
      {children}
    </Link>
  );
}

/* ---------- what a card shows ---------- */

/** A card's property values (not the title), skipping empty ones. `inline` lays them in a row (list view). */
export function CardFields({ row, props, people, inline = false }: { row: TableRow; props: Prop[]; people: Person[]; inline?: boolean }) {
  const { timeZone, firmTimeZone: relativeIn = TIME_ZONE } = useUserLocale();
  const map = useMemo(() => new Map(people.map((p) => [p.id, { name: p.name }])), [people]);
  const items = props.flatMap((p) => {
    if (p.type === "title" || p.type === "button") return [];
    const v = valueOf(row, p);
    if (v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length) || (typeof v === "object" && v && "error" in v)) return [];
    const ids = p.type === "select" || p.type === "status" ? [v as string] : p.type === "multi_select" ? (v as string[]) : null;
    const chips = ids?.map((id) => p.options.find((o) => o.id === id)).filter((o) => o !== undefined);
    const text = chips ? "" : p.type === "checkbox" ? p.name : textOf(p, v, { people: map, timeZone, relativeIn });
    if (!chips?.length && !text) return [];
    return [
      <span key={p.id} title={p.name} className={cx("flex min-w-0 items-center gap-1", inline ? "shrink-0" : "flex-wrap")}>
        {chips?.length ? chips.map((o) => <OptionChip key={o.id} option={o} />) : <>{p.type === "checkbox" ? <PropGlyph prop={p} size={12} /> : null}<span className={cx("truncate text-sm text-ink-2", typeof v === "number" && "num")}>{text}</span></>}
      </span>,
    ];
  });
  if (!items.length) return null;
  return <div className={cx("flex min-w-0 gap-1.5", inline ? "items-center gap-3 overflow-hidden" : "flex-col")}>{items}</div>;
}

const PREVIEW_H = { s: "h-24", m: "h-36", l: "h-52" } as const;

/** The card's top picture: the row page's cover, or the first image in a files property. Nothing when there's none. */
export function CardPreview({ row, card, props }: { row: TableRow; card: Card; props: Prop[] }) {
  let url: string | null | undefined = null;
  if (card.preview === "cover") url = row.coverUrl;
  if (card.preview === "files") {
    const p = props.find((x) => x.id === card.filesPropId) ?? props.find((x) => x.type === "files");
    const files = p ? row.props[p.id] : null;
    url = Array.isArray(files) ? (files as { name: string; url?: string }[]).find((f) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(f.name))?.url : null;
  }
  if (!url) return null;
  const gallery = galleryCover(url);
  return (
    <div aria-hidden className={cx("w-full shrink-0 overflow-hidden border-b border-line-faint bg-surface", PREVIEW_H[card.size])} style={gallery ? { background: gallery.css } : undefined}>
      {gallery ? null : (
        <img
          src={url}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          className={cx("size-full", card.fit ? "object-contain" : "object-cover")}
          style={{ objectPosition: `center ${row.coverPosition ?? 50}%` }}
        />
      )}
    </div>
  );
}

/* ---------- layout menu: open in, and card preview, size and fit ---------- */

export function LayoutMenu({ spec, setSpec, props, disabled, cards }: { spec: ViewSpec; setSpec: (p: Partial<ViewSpec>) => void; props: Prop[]; disabled: boolean; cards: boolean }) {
  const t = useTranslations("databaseViews");
  const card = cardOf(spec);
  const setCard = (patch: Partial<Card>) => setSpec({ card: { ...card, ...patch } });
  const files = props.filter((p) => p.type === "files");
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label={t("card.layout")} icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("card.layout")}>
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="layout-open">{t("openRowsIn")}</label>
            <select id="layout-open" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">{t("openIn.side")}</option>
              <option value="center">{t("openIn.center")}</option>
              <option value="full">{t("openIn.full")}</option>
            </select>
            {cards ? (
              <>
                <label htmlFor="layout-preview">{t("card.preview")}</label>
                <select
                  id="layout-preview"
                  value={card.preview === "files" ? `files:${card.filesPropId ?? files[0]?.id ?? ""}` : card.preview}
                  onChange={(e) => {
                    const v = e.target.value;
                    setCard(v.startsWith("files:") ? { preview: "files", filesPropId: v.slice(6) || undefined } : { preview: v as Card["preview"], filesPropId: undefined });
                  }}
                  className={selectClass}
                >
                  <option value="none">{t("none")}</option>
                  <option value="cover">{t("card.pageCover")}</option>
                  {files.map((p) => (
                    <option key={p.id} value={`files:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <label htmlFor="layout-size">{t("card.size")}</label>
                <select id="layout-size" value={card.size} onChange={(e) => setCard({ size: e.target.value as Card["size"] })} className={selectClass}>
                  <option value="s">{t("card.small")}</option>
                  <option value="m">{t("card.medium")}</option>
                  <option value="l">{t("card.large")}</option>
                </select>
                <label htmlFor="layout-fit" className="col-span-2 flex items-center gap-2">
                  <input id="layout-fit" type="checkbox" checked={card.fit} onChange={(e) => setCard({ fit: e.target.checked })} className={checkClass} />
                  {t.rich("card.fit", { i: (c) => <span className="text-ink-3">{c}</span> })}
                </label>
              </>
            ) : null}
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** The strip above a board, list or gallery: the layout menu, right-aligned. Grows when its content wraps (the calendar's header on phones), never spilling over the toolbar. */
export function ViewBar({ children }: { children: ReactNode }) {
  return <div className="flex min-h-9 items-center justify-end gap-1 max-sm:py-1">{children}</div>;
}

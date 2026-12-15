"use client";

/*
 * Shared by the board, list and gallery views (workspace-plan 3A): how a row opens (side peek, centre or full page,
 * per view), the card's preview and properties, and the layout menu that sets them (spec.openIn, spec.card).
 * A card's title is a link stretched over the whole card, so a card opens like a page, Cmd+click opens a new tab,
 * Enter follows the view's "open in", and Space peeks. Empty values stay off cards, as in Notion.
 */
import { Popover as RP } from "radix-ui";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { updatePageMeta } from "@/server/actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { textOf, valueOf } from "@/lib/props/registry";
import { galleryCover } from "@/lib/page-options";
import type { ViewSpec } from "@/lib/views/spec";
import { IconButton } from "@/components/ui/Button";
import { IconPlus, IconSliders, IconText } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { addProp } from "@/server/database-actions";
import { PROP_TYPES, TYPE_LABEL } from "@/lib/db-props";
import type { PropType } from "@/lib/props/types";
import { cx } from "@/components/ui/cx";
import { OptionChip, TYPE_ICON, type Person } from "../cells";
import { RowPeek } from "../RowPeek";
import { checkClass, popClass, selectClass, typeItem } from "../toolbar/styles";

const iconOf = (t: PropType) => TYPE_ICON[t as keyof typeof TYPE_ICON] ?? IconText;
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
export function useRowOpen(v: Pick<ViewProps, "spec" | "state" | "act" | "mapRow" | "people" | "readOnly"> & Partial<Pick<ViewProps, "databaseId" | "dbLocked">>) {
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
        onTitle={(title) => v.act(v.mapRow(live.id, (x) => ({ ...x, title })), () => updatePageMeta(live.id, { title }))}
        onClose={() => setOpen(null)}
        rows={allRows(v.state)}
        onNav={(row) => setOpen({ row, mode: open.mode })}
        onMode={(mode) => setOpen({ row: live, mode })}
        addProp={
          v.databaseId && !v.readOnly && !v.dbLocked ? (
            <AddColumn
              label="Add a property"
              count={v.state.props.length}
              onAdd={(name, type) =>
                v.act((s) => ({ ...s, props: [...s.props, { id: `new-${Date.now()}`, name, type, options: [], config: {}, description: null }] }), () => addProp(v.databaseId!, { name, type: type as never }))
              }
            />
          ) : undefined
        }
      />
    ) : null;
  const openRow = (row: TableRow) => setOpen({ row, mode: v.spec.openIn === "center" ? "center" : "side" });
  return { link, peek, openRow };
}

/** A title link stretched over its card (`relative` on the card). Children of the card that must stay clickable sit above it (`relative z-10`). */
export function RowLink({ row, link, className, children }: { row: TableRow; link: ReturnType<ReturnType<typeof useRowOpen>["link"]>; className?: string; children?: ReactNode }) {
  return (
    <Link
      {...link}
      draggable={false}
      className={cx(
        "min-w-0 outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-(--accent-mark)",
        className,
      )}
    >
      {row.iconEmoji ? <span className="mr-1.5">{row.iconEmoji}</span> : null}
      <span className={row.title ? "text-ink" : "text-ink-3"}>{row.title || "Untitled"}</span>
      {children}
    </Link>
  );
}

/* ---------- what a card shows ---------- */

/** A card's property values (not the title), skipping empty ones. `inline` lays them in a row (list view). */
export function CardFields({ row, props, people, inline = false }: { row: TableRow; props: Prop[]; people: Person[]; inline?: boolean }) {
  const map = useMemo(() => new Map(people.map((p) => [p.id, { name: p.name }])), [people]);
  const items = props.flatMap((p) => {
    if (p.type === "title" || p.type === "button") return [];
    const v = valueOf(row, p);
    if (v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length) || (typeof v === "object" && v && "error" in v)) return [];
    const ids = p.type === "select" || p.type === "status" ? [v as string] : p.type === "multi_select" ? (v as string[]) : null;
    const chips = ids?.map((id) => p.options.find((o) => o.id === id)).filter((o) => o !== undefined);
    const text = chips ? "" : p.type === "checkbox" ? p.name : textOf(p, v, { people: map });
    if (!chips?.length && !text) return [];
    return [
      <span key={p.id} title={p.name} className={cx("flex min-w-0 items-center gap-1", inline ? "shrink-0" : "flex-wrap")}>
        {chips?.length ? chips.map((o) => <OptionChip key={o.id} option={o} />) : <span className={cx("truncate text-sm text-ink-2", typeof v === "number" && "num")}>{text}</span>}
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
    url = Array.isArray(files) ? (files as { name: string; url: string }[]).find((f) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(f.name))?.url : null;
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
  const card = cardOf(spec);
  const setCard = (patch: Partial<Card>) => setSpec({ card: { ...card, ...patch } });
  const files = props.filter((p) => p.type === "files");
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label="Layout" icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label="Layout">
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="layout-open">Open rows in</label>
            <select id="layout-open" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">Side peek</option>
              <option value="center">Centre peek</option>
              <option value="full">Full page</option>
            </select>
            {cards ? (
              <>
                <label htmlFor="layout-preview">Card preview</label>
                <select
                  id="layout-preview"
                  value={card.preview === "files" ? `files:${card.filesPropId ?? files[0]?.id ?? ""}` : card.preview}
                  onChange={(e) => {
                    const v = e.target.value;
                    setCard(v.startsWith("files:") ? { preview: "files", filesPropId: v.slice(6) || undefined } : { preview: v as Card["preview"], filesPropId: undefined });
                  }}
                  className={selectClass}
                >
                  <option value="none">None</option>
                  <option value="cover">Page cover</option>
                  {files.map((p) => (
                    <option key={p.id} value={`files:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <label htmlFor="layout-size">Card size</label>
                <select id="layout-size" value={card.size} onChange={(e) => setCard({ size: e.target.value as Card["size"] })} className={selectClass}>
                  <option value="s">Small</option>
                  <option value="m">Medium</option>
                  <option value="l">Large</option>
                </select>
                <label htmlFor="layout-fit" className="col-span-2 flex items-center gap-2">
                  <input id="layout-fit" type="checkbox" checked={card.fit} onChange={(e) => setCard({ fit: e.target.checked })} className={checkClass} />
                  Fit image <span className="text-ink-3">(show it whole)</span>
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

/* ---------- adding a column ---------- */

/** The "+" column picker: name, then a type from every property type. `label` makes it a text row ("Add a property" in a row peek). */
export function AddColumn({ onAdd, count, label }: { onAdd: (name: string, type: PropType) => void; count: number; label?: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setName(""))}>
      {label ? (
        <RP.Trigger className="-mx-1.5 flex h-9 items-center gap-2 rounded-sm px-1.5 text-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark)">
          <IconPlus size={14} className="shrink-0" /> {label}
        </RP.Trigger>
      ) : (
        <RP.Trigger aria-label="Add a column" className="grid h-8 w-full place-items-center text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)">
          <IconPlus size={14} />
        </RP.Trigger>
      )}
      <RP.Portal>
        <RP.Content align={label ? "start" : "end"} sideOffset={2} collisionPadding={12} className={popClass}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder={`Column ${count}`} aria-label="New column name" autoFocus />
          <div className="flex flex-col">
            <p className="px-2 pb-1 text-xs font-medium text-ink-3">Pick a type to add it</p>
            <div className="grid grid-cols-2">
              {PROP_TYPES.filter((t) => t !== "title").map((t) => {
                const TI = iconOf(t);
                return (
                  <button
                    key={t}
                    type="button"
                    className={typeItem}
                    onClick={() => {
                      onAdd(name.trim() || (TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t), t);
                      setOpen(false);
                    }}
                  >
                    <TI size={14} /> {TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t}
                  </button>
                );
              })}
            </div>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

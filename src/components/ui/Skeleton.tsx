import { useTranslations } from "next-intl";
import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx";

/*
 * Skeletons ("Skeleton" in globals.css): ink at 7 % with a slow 1.6 s shimmer, shown only after 150 ms so a fast
 * load never flashes one. Shapes copy the real layout (same widths, row heights and gaps), so nothing moves when
 * the content arrives. Under reduced motion or ui.motion "off" the shimmer stops.
 */

/** The container: `aria-busy` plus a visually hidden "Loading…" (`label=""` when a nested group already says it). Wrap every skeleton in one. */
export function SkeletonGroup({ label, className, style, children }: { label?: string; className?: string; style?: CSSProperties; children: ReactNode }) {
  const t = useTranslations("common.skeleton");
  const text = label ?? t("loading");
  return (
    <div aria-busy="true" className={cx("pbs-skel-group", className)} style={style}>
      {text ? <span className="sr-only">{text}</span> : null}
      <div aria-hidden className="contents">
        {children}
      </div>
    </div>
  );
}

/** A box or a bar. Give it a size: `className="h-7 w-24"` or `w` (any CSS width, e.g. "60%"). */
export function Skeleton({ w, className, style }: { w?: string | number; className?: string; style?: CSSProperties }) {
  return <div className={cx("pbs-skel", className)} style={w === undefined ? style : { width: w, ...style }} />;
}

const WIDTHS = ["100%", "94%", "97%", "88%", "92%", "76%", "98%", "84%"];

/**
 * `lines` lines of text in the current (or className's) font size: each line is 1lh tall with a bar about the x-height of
 * the text, so the block is as tall as the paragraph it stands in for. Widths vary (or pass `widths`); the last line is short.
 */
export function SkeletonText({ lines = 3, widths, className, gap }: { lines?: number; widths?: string[]; className?: string; gap?: string }) {
  return (
    <div className={cx("flex flex-col", className)} style={gap ? { gap } : undefined}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="pbs-skel-line">
          <Skeleton w={widths?.[i % widths.length] ?? (i === lines - 1 && lines > 1 ? "58%" : WIDTHS[i % WIDTHS.length])} />
        </div>
      ))}
    </div>
  );
}

/**
 * A list row: an optional 16 px glyph, a title bar and an optional meta bar at the end, with a hairline under it.
 * Height is `--row-list` unless `h` names another class (`h-(--row-table)`, `h-14`).
 */
export function SkeletonRow({ title = "40%", meta, glyph = true, h = "h-(--row-list)", className }: { title?: string; meta?: string; glyph?: boolean; h?: string; className?: string }) {
  return (
    <div className={cx("flex items-center gap-3 border-b border-line", h, className)}>
      {glyph ? <Skeleton className="size-4 shrink-0" /> : null}
      <Skeleton className="h-3" w={title} />
      {meta ? <Skeleton className="ml-auto h-2.5 shrink-0" w={meta} /> : null}
    </div>
  );
}

const COLS = ["34%", "16%", "18%", "14%"];

/**
 * A table view: a 32 px header row and `rows` rows at `--row-table` (pitch, hairline included), `cols` cells each.
 * For src/components/database/views/TableView.tsx and the /p/[id] route; wrap it in a SkeletonGroup.
 */
export function TableSkeleton({ rows = 8, cols = 4, className }: { rows?: number; cols?: number; className?: string }) {
  const cells = (h: string) =>
    Array.from({ length: cols }, (_, c) => (
      <div key={c} className="flex items-center px-(--cell-x)" style={{ width: COLS[c % COLS.length] }}>
        <Skeleton className={h} w={c ? "60%" : "75%"} />
      </div>
    ));
  return (
    <div className={cx("flex flex-col border-t border-(--row-line)", className)}>
      <div className="flex h-8 border-b border-line">{cells("h-2")}</div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex h-(--row-table) border-b border-(--row-line)">
          {cells("h-2.5")}
        </div>
      ))}
    </div>
  );
}

/**
 * The editor body before the first sync (no title): three paragraphs, 8 lines, in the editor's 16/26 type with its
 * block rhythm (DESIGN.md "Editor"), so the first lines sit where the synced text lands.
 */
export function EditorSkeleton({ className }: { className?: string }) {
  return (
    <div className={cx("flex flex-col", className)} style={{ fontSize: "var(--fs-editor, calc(var(--fs-global, 14px) * 16 / 14))", lineHeight: "var(--lh-editor, 1.625)" }}>
      {[3, 2, 3].map((n, i) => (
        <SkeletonText key={i} lines={n} className="py-[calc(0.25em*var(--block-rhythm))]" />
      ))}
    </div>
  );
}

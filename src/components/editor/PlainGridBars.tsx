"use client";

/*
 * Old plain text grids (BlockNote's table, no longer offered in "/"): an always-visible bar above each one,
 * "This is a plain grid — Convert to full table". One click runs the same conversion as the block menu's
 * "Convert to full table" (first row → column names, the rest → rows). Nothing converts by itself.
 * The bars sit in a layer over the editor (outside its contenteditable), placed from each table's box;
 * globals.css leaves room above a table while a bar is shown.
 */
import { useBlockNoteEditor } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { IconTable } from "@/components/ui/icons";
import type { PageEditor } from "./blocks";
import { turnIntoDatabase } from "./menus";

type Bar = { id: string; top: number; left: number; width: number };

export function PlainGridBars() {
  const t = useTranslations("editor.plainGrid");
  const editor = useBlockNoteEditor<any, any, any>() as PageEditor;
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [bars, setBars] = useState<Bar[]>([]);

  useEffect(() => {
    const el = editor.domElement?.closest<HTMLElement>(".pbs-editor") ?? null;
    setRoot(el);
    if (!el) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const base = el.getBoundingClientRect();
        const out: Bar[] = [];
        editor.forEachBlock((b) => {
          if (b.type !== "table") return true;
          const box = el.querySelector(`[data-id="${b.id}"] > .bn-block-content`)?.getBoundingClientRect();
          if (box) out.push({ id: b.id, top: box.top - base.top, left: box.left - base.left, width: box.width });
          return true;
        });
        setBars((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
      });
    };
    measure();
    const off = editor.onChange(measure);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      off();
      ro.disconnect();
    };
  }, [editor]);

  if (!root || !editor.isEditable || !bars.length) return null;
  return createPortal(
    bars.map((b) => (
      <div
        key={b.id}
        className="pbs-grid-bar absolute z-[1] flex h-8 items-center gap-2 rounded-sm border border-line bg-surface px-2.5 text-sm text-ink-3"
        style={{ top: b.top, left: b.left, width: b.width }}
      >
        <IconTable size={14} className="shrink-0 text-ink-4" />
        <span className="min-w-0 truncate">{t("note")}</span>
        <button
          type="button"
          onClick={() => {
            const block = editor.getBlock(b.id);
            if (block) turnIntoDatabase(editor, block);
          }}
          className="ml-auto h-6 shrink-0 rounded-xs bg-accent px-2 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-hover"
        >
          {t("convert")}
        </button>
      </div>
    )),
    root,
  );
}

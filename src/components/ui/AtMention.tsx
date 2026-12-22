"use client";

/*
 * "@" offers people in a plain <input> or <textarea>, as the page editor's "@" menu does (same people:
 * getEditorDirectory). Picking writes "@Name "; typing on without picking leaves the text as typed.
 * Use: const at = useAtMention({ ref, set }); call at.change(next) from onChange, `if (at.key(e)) return e.preventDefault()`
 * first in onKeyDown, spread at.aria on the field, render at.menu, and after saving call
 * notifyTextMentions with at.taken(savedText). Parsing lives in src/lib/at-mention.ts.
 */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { applyMention, atQuery, matchPeople, mentionParts } from "@/lib/at-mention";
import { getEditorDirectory, type EditorDirectory } from "@/server/editor-actions";
import { cx } from "./cx";

type Field = HTMLInputElement | HTMLTextAreaElement;
type Person = EditorDirectory["people"][number];

// ponytail: one load per page view; someone added since shows after a reload.
let directory: Promise<EditorDirectory> | null = null;
function useDirectory(on: boolean) {
  const [dir, setDir] = useState<EditorDirectory | null>(null);
  useEffect(() => {
    if (!on || dir) return;
    let live = true;
    (directory ??= getEditorDirectory().catch((e) => ((directory = null), Promise.reject(e)))).then((d) => live && setDir(d), () => {});
    return () => {
      live = false;
    };
  }, [on, dir]);
  return dir;
}

/** Where the "@" is on screen: measured for a one-line input, the field's own box for a textarea. */
function caretRect(el: Field, start: number): DOMRect {
  const r = el.getBoundingClientRect();
  if (el instanceof HTMLTextAreaElement) return r;
  const cs = getComputedStyle(el);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return r;
  ctx.font = cs.font;
  const x = Math.min(r.right, Math.max(r.left, r.left + parseFloat(cs.paddingLeft) + ctx.measureText(el.value.slice(0, start)).width - el.scrollLeft));
  return new DOMRect(x, r.top, 0, r.height);
}

export function useAtMention(a: { ref: RefObject<Field | null>; set: (text: string) => void; off?: boolean; onPick?: (person: Person, text: string) => void }) {
  const [open, setOpen] = useState<{ start: number; query: string } | null>(null);
  const [at, setAt] = useState(0);
  const shut = useRef(-1); // the "@" that was answered (picked or Escape): it stays text
  const picked = useRef(new Map<string, string>());
  const dir = useDirectory(Boolean(open));
  const id = useId();
  const t = useTranslations("common.atMention");
  const items = open && dir ? matchPeople(dir.people, open.query) : [];
  const anchor = { current: { getBoundingClientRect: () => (a.ref.current && open ? caretRect(a.ref.current, open.start) : new DOMRect()) } };

  const close = () => (open && (shut.current = open.start), setOpen(null));
  const pick = (p: Person) => {
    const el = a.ref.current;
    if (!el || !open) return;
    const r = applyMention(el.value, open.start, el.selectionStart ?? el.value.length, p.name);
    picked.current.set(p.id, p.name);
    a.set(r.text);
    close();
    requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret));
    a.onPick?.(p, r.text);
  };
  const showing = items.length > 0;
  return {
    /** The field's value changed (call from onChange with the new value). */
    change(next: string) {
      if (a.off) return;
      const q = atQuery(next, a.ref.current?.selectionStart ?? next.length);
      if (!q || q.start !== shut.current) shut.current = -1;
      setOpen(q && q.start !== shut.current ? q : null);
      setAt(0);
    },
    /** True when the key was the menu's. */
    key(e: KeyboardEvent) {
      if (!showing) return false;
      const n = items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((x) => (x + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      else if (e.key === "Enter" || e.key === "Tab") pick(items[Math.min(at, n - 1)]);
      else if (e.key === "Escape") close();
      else return false;
      e.stopPropagation(); // a table grid would leave the cell
      return true;
    },
    /** The people picked here whose "@Name" is still in the saved text; asking forgets them. */
    taken(text: string) {
      const ids = [...picked.current].filter(([, name]) => text.includes(`@${name}`)).map(([pid]) => pid);
      picked.current.clear();
      return ids;
    },
    close: () => setOpen(null),
    aria: showing ? ({ "aria-autocomplete": "list", "aria-expanded": true, "aria-controls": id, "aria-activedescendant": `${id}-${Math.min(at, items.length - 1)}` } as const) : {},
    menu: showing ? (
      <RP.Root open onOpenChange={(o) => !o && close()}>
        <RP.Anchor virtualRef={anchor as unknown as RefObject<HTMLElement>} />
        <RP.Portal>
          <RP.Content align="start" sideOffset={4} collisionPadding={12} onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault() /* key() closes it; the field keeps its text and focus */} className="pop-in z-50 flex w-64 flex-col rounded-md bg-overlay p-1">
            <div id={id} role="listbox" aria-label={t("people")} className="flex flex-col">
              {items.map((p, i) => (
                <button
                  key={p.id}
                  id={`${id}-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === at}
                  onMouseDown={(e) => e.preventDefault()} // the field keeps focus
                  onMouseEnter={() => setAt(i)}
                  onClick={() => pick(p)}
                  className={cx("flex min-h-8 min-w-0 items-baseline gap-2 rounded-sm px-2 py-1 text-left text-base text-ink", i === at && "bg-hover")}
                >
                  <span className="shrink-0">{p.name}</span>
                  <span className="ml-auto min-w-0 truncate text-sm text-ink-3">{p.id === dir?.me.id ? t("you") : p.email}</span>
                </button>
              ))}
            </div>
          </RP.Content>
        </RP.Portal>
      </RP.Root>
    ) : null,
  };
}

/** The text's runs when it holds at least one "@Name" of a workspace person (shown as chips by MentionText), else null. */
export function useMentionParts(text: string) {
  const dir = useDirectory(text.includes("@"));
  if (!dir) return null;
  const parts = mentionParts(text, dir.people.map((p) => p.name));
  return parts.some((p) => p.mention) ? parts : null;
}

export function MentionText({ parts }: { parts: { text: string; mention: boolean }[] }) {
  return (
    <span className="truncate whitespace-pre">
      {parts.map((p, i) => (p.mention ? <span key={i} className="rounded-xs bg-hover font-medium text-ink">{p.text}</span> : p.text))}
    </span>
  );
}

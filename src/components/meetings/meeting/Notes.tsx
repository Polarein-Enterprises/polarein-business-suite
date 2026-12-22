"use client";
/*
 * 7.3 notes (MT-2 notepad, MT-3 enhanced notes). A plain BlockNote editor (default schema, no collab: each notepad is
 * one person's) saved as JSON blocks:
 * - MyNotes: the person's own notepad. Autosave 500 ms after typing stops and at least every 2 s while typing, with
 *   saveMyNotes' baseVersion; a CONFLICT (another tab) merges by block id: the server copy, my version of each block,
 *   then my blocks the server doesn't have. Never saves mid-composition (Hindi IME).
 * - EnhancedNotes: the merged notes. AI blocks carry a violet edge and an "AI" tag; the block under the cursor offers
 *   Keep, Remove and Jump to moment. Our marks (ai, segment_ids) aren't BlockNote's, so they're kept by block id.
 * Loaded with next/dynamic (ssr: false) by the meeting page.
 */
import "@blocknote/mantine/style.css";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { keepAiBlocks, removeAiBlocks, saveEnhancedNotes, saveMyNotes } from "@/server/meeting-actions";
import type { NoteBlock } from "@/lib/meetings/enhance";
import { clock } from "@/lib/meetings/transcript";
import { Button } from "@/components/ui/Button";
import { act } from "./shared";

type Blocks = Record<string, unknown>[];
export type NotesHandle = { addQuote(text: string): void; insertTime(ms: number): void };

const strip = (blocks: NoteBlock[]): Blocks => blocks.map(({ ai: _a, segment_ids: _s, ...b }) => ({ ...b, children: b.children ? strip(b.children) : [] }));
const sectionsToBlocks = (titles: string[]): Blocks => titles.flatMap((t) => [{ type: "heading", props: { level: 3 }, content: t }, { type: "paragraph", content: "" }]);

/** Merge after a conflict (spec Live logic 7): blocks missing on the server are kept. */
export function mergeById(server: Blocks, mine: Blocks): Blocks {
  const mineById = new Map(mine.map((b) => [b.id as string, b]));
  const out = server.map((b) => mineById.get(b.id as string) ?? b);
  const seen = new Set(out.map((b) => b.id as string));
  return [...out, ...mine.filter((b) => !seen.has(b.id as string))];
}

function Editor({ initial, editable, onChange, editorRef, aiIds, onCursor, placeholder }: { initial: Blocks; editable: boolean; onChange?: (doc: Blocks) => void; editorRef?: (e: ReturnType<typeof useCreateBlockNote>) => void; aiIds?: string[]; onCursor?: (blockId: string) => void; placeholder?: string }) {
  const editor = useCreateBlockNote({ initialContent: initial.length ? (initial as never) : undefined, placeholders: placeholder ? { emptyDocument: placeholder } : undefined });
  useEffect(() => {
    editorRef?.(editor);
  }, [editor, editorRef]);
  const css = useMemo(
    () =>
      (aiIds ?? [])
        .map((id) => `[data-meeting-notes] .bn-block-outer[data-id="${CSS.escape(id)}"] > .bn-block > .bn-block-content`)
        .join(",\n"),
    [aiIds],
  );
  return (
    <div data-meeting-notes className="pbs-editor min-h-40 pl-7 max-[767px]:pl-0">
      {css ? (
        <style>{`${css} { border-left: 2px solid oklch(0.62 0.19 293); padding-left: 8px; position: relative; }
${css.split(",\n").map((s) => `${s}::after`).join(",\n")} { content: "AI"; position: absolute; right: 0; top: 2px; font-size: 10px; font-weight: 600; letter-spacing: .04em; color: oklch(0.62 0.19 293); }`}</style>
      ) : null}
      <BlockNoteView
        editor={editor}
        editable={editable}
        theme="dark"
        onChange={() => onChange?.(editor.document as unknown as Blocks)}
        onSelectionChange={() => onCursor?.(editor.getTextCursorPosition().block.id)}
      />
    </div>
  );
}

/* My notepad ------------------------------------------------------------------------------------------------- */

type SaveState = "saved" | "saving" | "offline" | "error";

export const MyNotes = forwardRef<NotesHandle, { meetingId: string; version: number; content: Blocks; sections: string[]; live?: boolean; onSaved?: (version: number) => void; fail: (m: string) => void }>(function MyNotes(
  { meetingId, version, content, sections, live, onSaved, fail },
  ref,
) {
  const t = useTranslations("meetings.notes");
  const ed = useRef<ReturnType<typeof useCreateBlockNote> | null>(null);
  const base = useRef(version);
  const pending = useRef<Blocks | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstChange = useRef(0);
  const busy = useRef(false);
  const [state, setState] = useState<SaveState>("saved");
  const initial = useMemo(() => (content.length ? content : live ? sectionsToBlocks(sections) : []), []); // eslint-disable-line react-hooks/exhaustive-deps

  const flush = async () => {
    clearTimeout(timer.current);
    if (busy.current || !pending.current) return;
    if ((ed.current?.prosemirrorView as { composing?: boolean } | undefined)?.composing) return void (timer.current = setTimeout(flush, 500));
    busy.current = true;
    const doc = pending.current;
    pending.current = null;
    firstChange.current = 0;
    setState("saving");
    let offline = false;
    try {
      const r = await saveMyNotes(meetingId, base.current, doc);
      if (!r.ok) {
        setState("error");
        fail(r.error);
      } else if (r.data.ok) {
        base.current = r.data.version;
        onSaved?.(r.data.version);
        setState(pending.current ? "saving" : "saved");
      } else {
        // Another tab saved first: merge by block id and save again on top of its version.
        base.current = r.data.conflict.version;
        const merged = mergeById(r.data.conflict.content, doc);
        const e = ed.current;
        if (e && JSON.stringify(merged) !== JSON.stringify(doc)) e.replaceBlocks(e.document, merged as never);
        pending.current ??= merged;
      }
    } catch {
      pending.current ??= doc;
      offline = true;
      setState("offline");
      timer.current = setTimeout(flush, 5000);
    } finally {
      busy.current = false;
    }
    if (pending.current && !offline) timer.current = setTimeout(flush, 300);
  };

  const onChange = (doc: Blocks) => {
    pending.current = doc;
    setState("saving");
    const now = Date.now();
    firstChange.current ||= now;
    clearTimeout(timer.current);
    // 500 ms after typing stops, and at least every 2 s while typing.
    timer.current = setTimeout(flush, now - firstChange.current > 1500 ? 0 : 500);
  };

  useEffect(() => {
    const leave = () => void flush();
    window.addEventListener("pagehide", leave);
    return () => (window.removeEventListener("pagehide", leave), void flush());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    addQuote(text) {
      const e = ed.current;
      if (!e) return;
      const last = e.document.at(-1);
      const block = { type: "quote", content: text } as never;
      if (last) e.insertBlocks([block], last, "after");
      else e.replaceBlocks(e.document, [block]);
    },
    insertTime(ms) {
      ed.current?.insertInlineContent([{ type: "text", text: clock(ms), styles: { code: true } }, " "] as never);
    },
  }));

  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-ink-3" aria-live="polite">{{ saved: t("saved"), saving: t("saving"), offline: t("offline"), error: t("notSaved") }[state]}</p>
      <Editor initial={initial} editable onChange={onChange} editorRef={(e) => (ed.current = e)} placeholder={live ? t("typeHere") : t("yours")} />
    </div>
  );
});

/* Enhanced notes ---------------------------------------------------------------------------------------------- */

export function EnhancedNotes({ meetingId, content, onJump, fail }: { meetingId: string; content: NoteBlock[]; onJump?: (segmentId: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.notes");
  const ed = useRef<ReturnType<typeof useCreateBlockNote> | null>(null);
  const [marks, setMarks] = useState(() => new Map(content.filter((b) => b.ai).map((b) => [b.id, b.segment_ids ?? []])));
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"saved" | "saving">("saved");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const initial = useMemo(() => strip(content), []); // eslint-disable-line react-hooks/exhaustive-deps

  const withMarks = (doc: Blocks, m = marks): NoteBlock[] => (doc as NoteBlock[]).map((b) => (m.has(b.id) ? { ...b, ai: true, segment_ids: m.get(b.id) } : b));
  const apply = (next: NoteBlock[]) => {
    setMarks(new Map(next.filter((b) => b.ai).map((b) => [b.id, b.segment_ids ?? []])));
    const e = ed.current;
    if (e) e.replaceBlocks(e.document, strip(next) as never);
  };
  const onChange = (doc: Blocks) => {
    setState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      await act(saveEnhancedNotes(meetingId, withMarks(doc)), fail);
      setState("saved");
    }, 800);
  };
  const keep = async (ids: string[] | "all") => {
    clearTimeout(timer.current);
    const next = await act(keepAiBlocks(meetingId, ids), fail);
    if (next) apply(next as NoteBlock[]);
  };
  const remove = async (ids: string[] | "all") => {
    clearTimeout(timer.current);
    const next = await act(removeAiBlocks(meetingId, ids), fail);
    if (next) apply(next as NoteBlock[]);
  };
  const atAi = cursor && marks.has(cursor) ? cursor : null;
  const segs = atAi ? marks.get(atAi)! : [];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-7 flex-wrap items-center gap-2 text-xs text-ink-3">
        <span aria-live="polite">{state === "saving" ? t("saving") : t("saved")}</span>
        {marks.size ? (
          <>
            <span className="text-ink-4">·</span>
            <span>
              {t("additions", { count: marks.size })}
            </span>
            <Button size="sm" variant="ghost" onClick={() => void keep("all")}>{t("keepAll")}</Button>
            <Button size="sm" variant="ghost" onClick={() => void remove("all")}>{t("removeAll")}</Button>
          </>
        ) : null}
      </div>
      {atAi ? (
        <div role="toolbar" aria-label={t("aiText")} className="sticky top-0 z-10 flex flex-wrap items-center gap-1.5 rounded-sm border border-line bg-overlay px-2 py-1 text-sm shadow-sm pop-in">
          <span className="mr-1 text-xs font-semibold tracking-wide text-accent-text">AI</span>
          <span className="mr-auto text-ink-3">{t("fromTranscript")}</span>
          {segs.length && onJump ? <Button size="sm" variant="ghost" onClick={() => onJump(segs[0])}>{t("jump")}</Button> : null}
          <Button size="sm" variant="secondary" onClick={() => void keep([atAi])}>{t("keep")}</Button>
          <Button size="sm" variant="ghost" onClick={() => void remove([atAi])}>{t("remove")}</Button>
        </div>
      ) : null}
      <Editor initial={initial} editable onChange={onChange} editorRef={(e) => (ed.current = e)} aiIds={[...marks.keys()]} onCursor={setCursor} />
    </div>
  );
}

/** A read-only render of someone's enhanced notes (share recipients with notes in their scope). */
export function ReadOnlyNotes({ content }: { content: NoteBlock[] }) {
  const initial = useMemo(() => strip(content), [content]);
  return <Editor key={JSON.stringify(initial).length} initial={initial} editable={false} aiIds={content.filter((b) => b.ai).map((b) => b.id)} />;
}

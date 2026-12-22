"use client";

/*
 * "+ Component" under the editor: a gallery of page components by category, with search, a sketch and one line
 * each, plus "My components" (blocks people saved, src/server/component-actions.ts) and "Save selection as
 * component". Components that can't be built yet are listed, dimmed, with what they wait for.
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { deleteSavedComponent, listSavedComponents, saveComponent } from "@/server/component-actions";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconClose, IconSearch } from "@/components/ui/icons";
import { CATALOGUE, CATEGORIES, describeBlocks, stripIds, type Kind } from "@/lib/components";

/** Opens the gallery (the "/" menu's "Browse components"). */
export const OPEN_GALLERY_EVENT = "pbs:open-component-gallery";
/** Asks the gallery to save these blocks as a component (the drag-handle menu). detail: blocks. */
export const SAVE_COMPONENT_EVENT = "pbs:save-component";

type AnyBlock = { id: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: AnyBlock[] };
export type GalleryEditor = {
  document: AnyBlock[];
  getTextCursorPosition: () => { block: AnyBlock };
  getSelection: () => { blocks: AnyBlock[] } | undefined;
  insertBlocks: (blocks: unknown[], ref: string, placement: "before" | "after") => AnyBlock[];
  onSelectionChange: (cb: () => void) => (() => void) | void;
  onChange?: (cb: () => void) => (() => void) | void;
};
type Saved = Extract<Awaited<ReturnType<typeof listSavedComponents>>, { ok: true }>["data"][number];

/** Inserts blocks after `refId` (or at the end); an empty line takes them above it, so it stays to type on. */
function place(editor: GalleryEditor, refId: string | null, blocks: unknown[]) {
  const ref = (refId ? findBlock(editor.document, refId) : null) ?? editor.document[editor.document.length - 1];
  const empty = ref.type === "paragraph" && Array.isArray(ref.content) && !ref.content.length;
  editor.insertBlocks(blocks, ref.id, empty ? "before" : "after");
}
function findBlock(list: AnyBlock[], id: string): AnyBlock | null {
  for (const b of list) {
    if (b.id === id) return b;
    const hit = b.children?.length ? findBlock(b.children, id) : null;
    if (hit) return hit;
  }
  return null;
}

/* Sketches, 64 × 40, monochrome ---------------------------------------------------------------------------- */

const S = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 64 40" width={64} height={40} fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" aria-hidden className="shrink-0 text-ink-3">
    {children}
  </svg>
);
const SKETCH: Record<string, ReactNode> = {
  table: <S><rect x="6" y="6" width="52" height="28" rx="2" /><path d="M6 14h52M6 22h52M6 30h52M24 6v28M42 6v28" /></S>,
  chart: <S><path d="M8 34h48" /><rect x="12" y="20" width="7" height="14" /><rect x="24" y="10" width="7" height="24" /><rect x="36" y="16" width="7" height="18" /><rect x="48" y="24" width="5" height="10" /></S>,
  kpi: <S><text x="8" y="28" fontSize="20" fill="currentColor" stroke="none" fontWeight="600">42</text><path d="M38 30h18" /></S>,
  progress: <S><rect x="8" y="17" width="48" height="6" rx="3" /><path d="M11 20h26" strokeWidth={4} /></S>,
  mytasks: <S><rect x="8" y="8" width="6" height="6" rx="1" /><rect x="8" y="18" width="6" height="6" rx="1" /><rect x="8" y="28" width="6" height="6" rx="1" /><path d="M18 11h30M18 21h24M18 31h28" /></S>,
  agenda: <S><rect x="8" y="6" width="48" height="28" rx="2" /><path d="M8 13h48M16 19h4M28 19h4M40 19h4M16 26h4M28 26h4" /></S>,
  people: <S><circle cx="16" cy="16" r="5" /><circle cx="32" cy="16" r="5" /><circle cx="48" cy="16" r="5" /><path d="M9 32c1.5-4 4-6 7-6s5.5 2 7 6M25 32c1.5-4 4-6 7-6s5.5 2 7 6M41 32c1.5-4 4-6 7-6s5.5 2 7 6" /></S>,
  children: <S><path d="M10 8h6l3 3v6h-9zM10 24h6l3 3v6h-9zM24 13h28M24 29h22" /></S>,
  toc: <S><path d="M8 9h34M14 17h30M14 25h26M8 33h36" /></S>,
  button: <S><rect x="12" y="12" width="40" height="16" rx="3" /><path d="M24 20h16M32 16v8" /></S>,
  form: <S><path d="M8 9h16" /><rect x="8" y="12" width="48" height="7" rx="1" /><path d="M8 25h12" /><rect x="8" y="28" width="48" height="7" rx="1" /></S>,
  drive: <S><path d="M10 12h14l4 4h26v18H10z" /></S>,
  gdoc: <S><path d="M22 5h14l7 7v23H22z" /><path d="M27 18h11M27 23h11M27 28h7" /></S>,
  gmail: <S><rect x="12" y="10" width="40" height="22" rx="2" /><path d="m12 11 20 13 20-13" /></S>,
  meetings: <S><rect x="27" y="6" width="10" height="18" rx="5" /><path d="M21 20a11 11 0 0 0 22 0M32 31v4" /></S>,
  approval: <S><circle cx="32" cy="20" r="12" /><path d="m26 20 4 4 8-8" /></S>,
  timeline: <S><path d="M8 34h48" /><rect x="10" y="8" width="22" height="5" rx="2" /><rect x="22" y="17" width="26" height="5" rx="2" /><rect x="34" y="26" width="18" height="5" rx="2" /></S>,
  feed: <S><circle cx="11" cy="11" r="2" /><circle cx="11" cy="20" r="2" /><circle cx="11" cy="29" r="2" /><path d="M18 11h34M18 20h28M18 29h32" /></S>,
  saved: <S><rect x="8" y="6" width="48" height="28" rx="2" strokeDasharray="3 3" /><path d="M20 16h24M20 24h16" /></S>,
};

/* Save dialog ------------------------------------------------------------------------------------------------ */

function SaveDialog({ blocks, onClose }: { blocks: AnyBlock[]; onClose: (saved: boolean) => void }) {
  const t = useTranslations("editor.gallery");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = await saveComponent({ name, description, blocks: stripIds(blocks) });
      if (!r.ok) return setError(r.error);
      onClose(true);
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose(false)}
      title={t("saveTitle")}
      description={t("saveNote", { count: blocks.length, summary: describeBlocks(blocks) })}
      footer={
        <>
          <Button variant="ghost" onClick={() => onClose(false)}>
            {t("cancel")}
          </Button>
          <Button variant="primary" disabled={pending || !name.trim()} onClick={save}>
            {t("save")}
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), save())} className="flex flex-col gap-2">
        <Input value={name} onChange={(e) => (setName(e.target.value), setError(undefined))} maxLength={100} placeholder={t("namePlaceholder")} aria-label={t("name")} autoFocus />
        <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder={t("descriptionPlaceholder")} aria-label={t("description")} />
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

/* Gallery ---------------------------------------------------------------------------------------------------- */

const tab = "h-7 rounded-sm px-2 text-sm font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink aria-pressed:bg-active aria-pressed:text-ink";
const card = "flex items-start gap-3 rounded-md border border-line p-2.5 text-left transition-[background-color,border-color]";

export function ComponentGallery({ editor }: { editor: GalleryEditor }) {
  const t = useTranslations("editor.gallery");
  const tc = useTranslations("labels.component");
  const tCategory = useTranslations("labels.componentCategory");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("All");
  const [saved, setSaved] = useState<Saved[] | null>(null);
  const [saving, setSaving] = useState<AnyBlock[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const last = useRef<string | null>(null);

  // Where to insert: the block the cursor was last in (clicking the button takes focus from the editor).
  useEffect(() => {
    const off = editor.onSelectionChange(() => (last.current = editor.getTextCursorPosition().block.id));
    return () => void (typeof off === "function" && off());
  }, [editor]);
  useEffect(() => {
    const show = () => setOpen(true);
    const save = (e: Event) => setSaving((e as CustomEvent<AnyBlock[]>).detail);
    window.addEventListener(OPEN_GALLERY_EVENT, show);
    window.addEventListener(SAVE_COMPONENT_EVENT, save);
    return () => {
      window.removeEventListener(OPEN_GALLERY_EVENT, show);
      window.removeEventListener(SAVE_COMPONENT_EVENT, save);
    };
  }, []);
  const loadSaved = () => listSavedComponents().then((r) => setSaved(r.ok ? r.data : []), () => setSaved([]));
  useEffect(() => {
    if (open) void loadSaved();
    else setQ("");
  }, [open]);

  const query = q.trim().toLowerCase();
  const hit = (s: string) => !query || s.toLowerCase().includes(query);
  const items = CATALOGUE.filter((i) => (cat === "All" || i.category === cat) && (hit(`${i.name} ${i.description} ${i.keywords}`) || hit(`${tc(`${i.key}.name`)} ${tc(`${i.key}.description`)}`))).sort((a, b) => Number(!a.kind) - Number(!b.kind));
  const mine = (saved ?? []).filter((s) => hit(`${s.name} ${s.description ?? ""}`));
  const showMine = cat === "All" || cat === "Mine";

  const insertKind = (kind: Kind) => {
    place(editor, last.current, [{ type: "component", props: { kind, config: "{}" } }]);
    setOpen(false);
  };
  const insertBlock = (type: "drive_folder" | "drive_file") => {
    place(editor, last.current, [{ type } as never]);
    setOpen(false);
  };
  const insertSaved = (s: Saved) => {
    try {
      place(editor, last.current, stripIds(s.blocks as unknown as AnyBlock[]));
      setOpen(false);
    } catch {
      setNote(t("cantHold", { name: s.name }));
    }
  };
  const saveSelection = () => {
    const sel = editor.getSelection()?.blocks;
    const blocks = sel?.length ? sel : last.current ? [findBlock(editor.document, last.current)].filter((b): b is AnyBlock => Boolean(b)) : [];
    if (!blocks.length) return setNote(t("selectFirst"));
    setOpen(false);
    setSaving(blocks);
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="top"
        className="max-h-(--radix-popover-content-available-height) w-[560px] overflow-y-auto p-3"
        trigger={
          <button type="button" className="rounded-sm px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink" aria-haspopup="dialog">
            {t("open")}
          </button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="relative">
            <IconSearch size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} className="pl-8 min-[768px]:pl-8" autoFocus />
          </div>
          <div role="group" aria-label={t("category")} className="flex flex-wrap gap-0.5">
            {["All", ...CATEGORIES.slice(0, 5), "Mine", ...CATEGORIES.slice(5)].map((c) => (
              <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)} className={tab}>
                {c === "All" ? t("all") : c === "Mine" ? t("mine") : c === "Coming" ? t("coming") : tCategory(c)}
              </button>
            ))}
          </div>
          <div className="grid max-h-[min(420px,55dvh)] grid-cols-2 gap-2 overflow-y-auto">
            {showMine
              ? mine.map((s) => (
                  <div key={s.id} className={cx(card, "relative hover:border-line-strong hover:bg-hover")}>
                    <button type="button" className="absolute inset-0" aria-label={t("insert", { name: s.name })} onClick={() => insertSaved(s)} />
                    {SKETCH.saved}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-base font-medium text-ink">{s.name}</span>
                      <span className="line-clamp-2 text-sm text-ink-3">{s.description || describeBlocks(s.blocks as unknown as AnyBlock[])}</span>
                    </span>
                    {s.mine ? (
                      <IconButton
                        size="sm"
                        noTooltip
                        label={t("remove", { name: s.name })}
                        icon={<IconClose size={13} />}
                        className="relative -mt-1 -mr-1"
                        onClick={async () => {
                          if (!confirm(t("removeConfirm", { name: s.name }))) return;
                          const r = await deleteSavedComponent(s.id);
                          if (!r.ok) setNote(r.error);
                          void loadSaved();
                        }}
                      />
                    ) : null}
                  </div>
                ))
              : null}
            {cat !== "Mine"
              ? items.map((i) => (
                  <button key={i.key} type="button" disabled={!i.kind && !i.block} onClick={() => (i.kind ? insertKind(i.kind) : i.block && insertBlock(i.block))} className={cx(card, i.kind || i.block ? "hover:border-line-strong hover:bg-hover" : "cursor-default opacity-55")}>
                    {SKETCH[i.key]}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-base font-medium text-ink">{tc(`${i.key}.name`)}</span>
                      <span className="line-clamp-2 text-sm text-ink-3">{tc(`${i.key}.${i.needs ? "needs" : "description"}`)}</span>
                    </span>
                  </button>
                ))
              : null}
            {cat === "Mine" && saved && !mine.length ? <p className="col-span-2 py-2 text-sm text-ink-3">{query ? t("noSaved") : t("noneSaved")}</p> : null}
            {cat !== "Mine" && !items.length && !(showMine && mine.length) ? <p className="col-span-2 py-2 text-sm text-ink-3">{t("noMatch", { query: q })}</p> : null}
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-2.5">
            <span className="text-sm text-ink-3">{note ?? t("gearHint")}</span>
            <Button size="sm" onClick={saveSelection}>
              {t("saveSelection")}
            </Button>
          </div>
        </div>
      </Popover>
      {saving ? (
        <SaveDialog
          blocks={saving}
          onClose={(ok) => {
            setSaving(null);
            if (ok) setNote(t("saved"));
          }}
        />
      ) : null}
    </>
  );
}

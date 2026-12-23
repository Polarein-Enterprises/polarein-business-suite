"use client";

/*
 * /new (the sidebar's "+" on a teamspace, My pages or a page): a title field and, under it, everything that can
 * be built there. Nothing exists until a kind is picked: the pick calls the same create actions the old "+" menu
 * used (they check access), then replaces this URL with the new item's. Leaving with a typed title keeps it as a
 * page; Escape, or leaving with nothing typed, makes nothing.
 * Keys: Enter in the title makes an empty page, arrows move between tiles, Enter picks, Escape goes back.
 */
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { createPage, trashPage, updatePageMeta } from "@/server/actions";
import { createDashboard } from "@/server/dashboard-actions";
import { addProp, createDatabase, listDbTemplates } from "@/server/database-actions";
import { createDatabaseForm } from "@/server/form-actions";
import { createPageFromTemplate, listPageTemplates } from "@/server/page-tools";
import { updateView } from "@/server/view-actions";
import { BUILTIN_TEMPLATES } from "@/lib/db-templates";
import { BUILTIN_PAGE_TEMPLATES } from "@/lib/page-templates";
import { defaultSpec, type ViewType } from "@/lib/views/spec";
import { IconBoard, IconCalendar, IconDashboard, IconDocument, IconGallery, IconPage, IconTable, IconText, IconTimeline, IconUpload, IconUsers } from "@/components/ui/icons";

const ImportSpreadsheetDialog = dynamic(() => import("@/components/database/ImportSpreadsheetDialog").then((m) => m.ImportSpreadsheetDialog), { ssr: false });

type Result = { ok: true; data: string } | { ok: false; error: string };
type SavedTable = Awaited<ReturnType<typeof listDbTemplates>>[number];
type SavedPage = Awaited<ReturnType<typeof listPageTemplates>>[number];
let savedCache: { tables: SavedTable[]; pages: SavedPage[] } | null = null;

/** A view kind (with the English name a new view is saved under), and the columns a blank table needs for that view to show something (a board its columns, a calendar its dates). */
const VIEWS: [ViewType, string, ReactNode, { name: string; type: "status" | "date" | "person" }[]?][] = [
  ["table", "Table", <IconTable key="i" size={18} />],
  ["board", "Board", <IconBoard key="i" size={18} />, [{ name: "Status", type: "status" }]],
  ["list", "List", <IconText key="i" size={18} />],
  ["gallery", "Gallery", <IconGallery key="i" size={18} />],
  ["calendar", "Calendar", <IconCalendar key="i" size={18} />, [{ name: "Date", type: "date" }]],
  ["timeline", "Timeline", <IconTimeline key="i" size={18} />, [{ name: "Date", type: "date" }]],
  ["workload", "Workload", <IconUsers key="i" size={18} />, [{ name: "Assignee", type: "person" }, { name: "Date", type: "date" }]],
];

const tile =
  "flex min-h-11 min-w-0 items-center gap-3 rounded-md px-3 text-left text-base text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:ring-2 focus-visible:ring-accent";
const grid = "grid grid-cols-1 gap-1 min-[560px]:grid-cols-2 min-[900px]:grid-cols-3";

const heading = "px-3 pt-5 pb-1 text-xs font-medium text-ink-3";
const Emoji = ({ children }: { children: ReactNode }) => <span className="text-md leading-none">{children}</span>;
/** Tiles are disabled while a pick is being made (aria-busy on their container). */
const Tile = ({ icon, label, onPick }: { icon: ReactNode; label: string; onPick: () => void }) => (
  <button type="button" data-tile onClick={onPick} className={tile}>
    <span className="grid size-5 shrink-0 place-items-center text-ink-3">{icon}</span>
    <span className="truncate">{label}</span>
  </button>
);

export function NewItem() {
  const router = useRouter();
  const q = useSearchParams();
  const t = useTranslations("workspace.newItem");
  const tPage = useTranslations("labels.pageTemplate");
  const tTable = useTranslations("labels.tableTemplate");
  const home = { teamspaceId: q.get("teamspace"), parentId: q.get("parent") };
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const [saved, setSaved] = useState(savedCache);
  const [pending, start] = useTransition();
  const tiles = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  // What leaving this screen should keep: the typed title, unless something was made or Escape was pressed.
  const leave = useRef({ title: "", home, done: false });
  leave.current.title = title.trim();
  leave.current.home = home;

  useEffect(() => {
    void Promise.all([listDbTemplates(), listPageTemplates()]).then(([tables, pages]) => setSaved((savedCache = { tables, pages })));
    const l = leave.current;
    return () => {
      if (l.title && !l.done) void createPage({ ...l.home, title: l.title });
    };
  }, []);

  /** Runs a create, gives the new item the typed title, and opens it in place of this screen. */
  const make = (create: () => Promise<Result>, opts: { titled?: boolean; then?: (id: string) => Promise<{ ok: boolean; error?: string }>; query?: string } = {}) =>
    start(async () => {
      // One at a time (a held Enter), and from here the typed title belongs to this item: leaving mid-create must not also make a page.
      if (leave.current.done) return;
      leave.current.done = true;
      const fail = (message: string) => ((leave.current.done = false), setError(message));
      setError("");
      const r = await create().catch(() => ({ ok: false as const, error: t("failed") }));
      if (!r.ok) return fail(r.error);
      const after = await opts.then?.(r.data);
      if (after && !after.ok) {
        await trashPage(r.data); // half-made (a table without its form): don't leave it behind
        return fail(after.error ?? t("failed"));
      }
      const typed = leave.current.title;
      if (typed && !opts.titled) await updatePageMeta(r.data, { title: typed });
      router.replace(`/p/${r.data}${opts.query ?? ""}`);
    });

  const blankTable = () => createDatabase({ ...home, template: "blank" });
  const emptyPage = () => make(() => createPage({ ...home, title: title.trim() }), { titled: true });
  const view = ([type, name, , needs]: (typeof VIEWS)[number]) =>
    make(blankTable, {
      then: async (id) => {
        if (type === "table") return { ok: true };
        for (const col of needs ?? []) {
          const r = await addProp(id, col);
          if (!r.ok) return r;
        }
        return updateView(id, null, { name, spec: defaultSpec(type) });
      },
    });
  const form = () => make(blankTable, { then: (id) => createDatabaseForm(id, title.trim() || undefined), query: "?forms" });
  const importMarkdown = (f: File) =>
    make(async () => {
      const body = new FormData();
      body.append("file", f);
      if (home.parentId) body.append("parentId", home.parentId);
      else if (home.teamspaceId) body.append("teamspaceId", home.teamspaceId);
      const res = await fetch("/api/pages/import", { method: "POST", body }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { id?: string; error?: string } | null;
      return res?.ok && data?.id ? { ok: true, data: data.id } : { ok: false, error: data?.error ?? t("importFailed") };
    }, { titled: true });

  const cancel = () => {
    leave.current.done = true;
    router.back();
  };

  /** Arrow keys between tiles by where they sit on screen, so it works for one, two or three columns. Up from the top row returns to the title. */
  const onTileKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>)[e.key];
    const from = document.activeElement as HTMLElement | null;
    if (!dir || !from?.matches("[data-tile]")) return;
    e.preventDefault();
    const a = from.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let score = Infinity;
    for (const el of tiles.current!.querySelectorAll<HTMLElement>("[data-tile]")) {
      const b = el.getBoundingClientRect();
      const dx = b.left - a.left;
      const dy = b.top - a.top;
      const ahead = dir[0] ? Math.abs(dy) < 4 && dx * dir[0] > 0 : dy * dir[1] > 4;
      const d = dir[0] ? Math.abs(dx) : Math.abs(dy) * 10 + Math.abs(dx);
      if (ahead && d < score) (best = el), (score = d);
    }
    if (best) best.focus();
    else if (e.key === "ArrowUp") document.getElementById("new-title")?.focus();
  };


  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col" onKeyDown={(e) => e.key === "Escape" && !importing && cancel()}>
      <input
        id="new-title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.preventDefault(), emptyPage());
          else if (e.key === "ArrowDown") (e.preventDefault(), tiles.current?.querySelector<HTMLElement>("[data-tile]")?.focus());
        }}
        maxLength={500}
        placeholder={t("untitled")}
        aria-label={t("title")}
        autoFocus
        autoComplete="off"
        style={{ fontFamily: "var(--font-headings, var(--font-editor, var(--font-global)))" }}
        className="min-w-0 bg-transparent px-3 text-page-title font-bold text-ink outline-none pointer-coarse:min-h-11 placeholder:text-ink-4"
      />
      <p role="alert" className="min-h-5 px-3 pt-2 text-sm text-danger-ink">
        {error}
      </p>
      <div ref={tiles} onKeyDown={onTileKey} aria-busy={pending} inert={pending || undefined} className="flex flex-col aria-busy:opacity-60">
        <div className={grid}>
          <Tile icon={<IconPage size={18} />} label={t("empty")} onPick={emptyPage} />
          {VIEWS.map((v) => (
            <Tile key={v[0]} icon={v[2]} label={t(`views.${v[0]}`)} onPick={() => view(v)} />
          ))}
          <Tile icon={<IconDocument size={18} />} label={t("form")} onPick={form} />
          <Tile icon={<IconDashboard size={18} />} label={t("dashboard")} onPick={() => make(() => createDashboard({ ...home, title: title.trim() || undefined }), { titled: true })} />
          <Tile icon={<IconUpload size={18} />} label={t("importSpreadsheet")} onPick={() => setImporting(true)} />
          <Tile icon={<IconUpload size={18} />} label={t("importMarkdown")} onPick={() => file.current?.click()} />
        </div>
        <h2 className={heading}>{t("pageTemplates")}</h2>
        <div className={grid}>
          {BUILTIN_PAGE_TEMPLATES.map((p) => (
            <Tile key={p.key} icon={<Emoji>{p.icon}</Emoji>} label={tPage(p.key)} onPick={() => make(() => createPageFromTemplate({ ...home, template: p.key }))} />
          ))}
          {saved?.pages.map((t) => (
            <Tile key={t.id} icon={t.icon ? <Emoji>{t.icon}</Emoji> : <IconPage size={18} />} label={t.name} onPick={() => make(() => createPageFromTemplate({ ...home, template: t.id }))} />
          ))}
        </div>
        <h2 className={heading}>{t("tableTemplates")}</h2>
        <div className={grid}>
          {BUILTIN_TEMPLATES.filter((t) => t.key !== "blank").map((t) => (
            <Tile key={t.key} icon={t.definition.icon ? <Emoji>{t.definition.icon}</Emoji> : <IconTable size={18} />} label={tTable(t.key)} onPick={() => make(() => createDatabase({ ...home, template: t.key }))} />
          ))}
          {saved?.tables.map((t) => (
            <Tile key={t.id} icon={<IconTable size={18} />} label={t.name} onPick={() => make(() => createDatabase({ ...home, template: t.id }))} />
          ))}
        </div>
      </div>
      <input
        ref={file}
        type="file"
        hidden
        accept=".md,.markdown,.zip,text/markdown,application/zip"
        aria-label={t("markdownFile")}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) importMarkdown(f);
        }}
      />
      {importing ? <ImportSpreadsheetDialog open onOpenChange={setImporting} onCreated={() => (leave.current.done = true)} teamspaceId={home.teamspaceId} parentId={home.parentId} /> : null}
    </div>
  );
}

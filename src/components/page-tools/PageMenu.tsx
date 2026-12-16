"use client";

/*
 * The page "⋯" menu, laid out like Notion's: style, page actions, display options, history and comments,
 * import/export/template, and a footer with the word count and the last edit. It owns the dialogs it opens.
 * Exported pieces (PageActions) can back the sidebar row menu too.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { duplicatePage, movePage, trashPage } from "@/server/actions";
import { listPageTemplates, savePageTemplate } from "@/server/page-tools";
import { BASE_FONTS, MORE_FONTS, fontLabel } from "@/lib/page-fonts";
import { COMMENTS_EVENT, UNDO_EVENT } from "@/components/editor/CommentsButton";
import type { FontStyle, PageOptionKey, PageWidth, ResolvedPageOptions } from "@/lib/page-options";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import {
  IconCheck,
  IconChevronRight,
  IconClock,
  IconCopy,
  IconDocument,
  IconEye,
  IconLink,
  IconMore,
  IconSliders,
  IconStar,
  IconTrash,
  IconUndo,
  IconUpload,
  IconArrowUpRight,
  IconPlay,
  IconPage,
} from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { openSend } from "@/components/share/SendDialog";
import { MakeCopyDialog } from "@/components/share/MakeCopy";
import { OPEN_HISTORY_EVENT } from "@/components/share/SharePopover";
import { menuClass, itemClass } from "@/components/database/AddMenu";
import { Destinations, type Destination } from "./Destinations";
import { HistoryPanel, formatWhen } from "./HistoryPanel";
import { VerifyBadge, VerifyMenu } from "./Verify"; // 4C
import { PageAnalytics, openPageAnalytics } from "./Analytics"; // 5B
import { IconActivity, IconChevronDown, IconMeetings } from "@/components/ui/icons"; // 5B
import { NotionImport, openNotionImport } from "./NotionImport"; // 5B

export type SetOption = <K extends PageOptionKey>(key: K, value: ResolvedPageOptions[K] | null) => void;
type Notify = (text: string, undo?: () => void) => void;

const WIDTHS: [PageWidth, string][] = [
  ["default", "Default"],
  ["wide", "Wide"],
  ["full", "Full"],
];
const STYLES = BASE_FONTS.map((b) => [b.id, b.label, b.stack] as [FontStyle, string, string]);

/** "More fonts": a searchable list, each name drawn in its own face (which is what makes the browser fetch that font). */
function MoreFonts({ value, disabled, onPick }: { value: string; disabled: boolean; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = MORE_FONTS.filter((x) => x.label.toLowerCase().includes(q.trim().toLowerCase()));
  const groups = (["Sans", "Serif", "Display", "Mono"] as const).map((g) => [g, list.filter((x) => x.group === g)] as const).filter(([, l]) => l.length);
  const custom = MORE_FONTS.some((x) => x.id === value);
  return (
    <div className="px-1 pb-1">
      <DM.Item
        disabled={disabled}
        onSelect={(e) => (e.preventDefault(), setOpen(!open))}
        className="flex h-8 cursor-default items-center justify-between rounded-sm px-2 text-sm text-ink-2 outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-hover"
      >
        <span>More fonts</span>
        <span className="flex items-center gap-1 text-ink-3">
          {custom ? <span className="max-w-28 truncate text-xs">{fontLabel(value)}</span> : null}
          <IconChevronDown size={14} className={open ? "" : "-rotate-90"} />
        </span>
      </DM.Item>
      {open ? (
        <div className="mt-1 flex flex-col gap-1">
          {/* Keys typed here are for the search box, not the menu's type-ahead. */}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}
            placeholder="Search fonts"
            aria-label="Search fonts"
            className="h-7 rounded-sm border border-line-input bg-transparent px-2 text-sm outline-none placeholder:text-ink-3 focus:border-accent"
          />
          <div role="radiogroup" aria-label="More fonts" className="max-h-56 overflow-y-auto">
            {groups.map(([g, l]) => (
              <div key={g}>
                <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-ink-3">{g}</p>
                {l.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="radio"
                    aria-checked={value === x.id}
                    disabled={disabled}
                    onClick={() => onPick(x.id)}
                    style={{ fontFamily: x.stack }}
                    className={cx("flex h-8 w-full items-center rounded-sm px-2 text-left text-base outline-none hover:bg-hover focus-visible:bg-hover disabled:opacity-45", value === x.id ? "bg-accent-soft text-ink" : "text-ink-2")}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
            ))}
            {groups.length ? null : <p className="px-2 py-2 text-sm text-ink-3">No font matches.</p>}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Words in the page body as shown (the editor's text, split on whitespace). */
const wordCount = () => {
  const text = document.querySelector<HTMLElement>("[data-page-body] .bn-editor")?.innerText ?? "";
  return text.trim() ? text.trim().split(/\s+/).length : 0;
};

/** Undo in the editor: the same editor.undo() its Mod-Z runs. */
const undoInEditor = () => window.dispatchEvent(new Event(UNDO_EVENT));

/** Copy link, Duplicate, Move to Trash: shared with the sidebar row menu if it wants them. */
export function usePageActions(pageId: string, homeHref: string, notify: Notify) {
  const router = useRouter();
  const [, start] = useTransition();
  return {
    copyLink: async () => {
      await navigator.clipboard.writeText(new URL(`/p/${pageId}`, location.origin).href);
      notify("Link copied");
    },
    duplicate: () =>
      start(async () => {
        const r = await duplicatePage(pageId);
        if (!r.ok) return notify(r.error);
        router.push(`/p/${r.data}`);
      }),
    trash: () =>
      start(async () => {
        const r = await trashPage(pageId);
        if (!r.ok) return notify(r.error);
        router.push(homeHref);
      }),
  };
}

function Check({ on }: { on: boolean }) {
  return <span className="grid w-[15px] place-items-center">{on ? <IconCheck size={14} /> : null}</span>;
}

export function PageMenu({
  page,
  homeHref,
  opts,
  setOption,
  fav,
  toggleFav,
  lastEdited,
  notify,
  exportOff = false,
  copyOff = false,
  canEdit = true,
}: {
  page: { id: string; title: string };
  homeHref: string;
  opts: ResolvedPageOptions;
  setOption: SetOption;
  fav: boolean;
  toggleFav: () => void;
  lastEdited: { name: string | null; at: string } | null;
  notify: Notify;
  /** Settings ▸ Security "Allow page export" is off and I'm not an owner or admin. */
  exportOff?: boolean;
  /** 7.1: download, print and copy are off for me (a viewer or commenter, and the page turned them off). */
  copyOff?: boolean;
  canEdit?: boolean;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<null | "move" | "import" | "template" | "customize" | "history" | "copy">(null);
  const [words, setWords] = useState(0);
  useEffect(() => {
    const open = () => setDialog("history");
    window.addEventListener(OPEN_HISTORY_EVENT, open);
    return () => window.removeEventListener(OPEN_HISTORY_EVENT, open);
  }, []);
  const actions = usePageActions(page.id, homeHref, notify);
  const close = (o: boolean) => !o && setDialog(null);
  const item = (icon: ReactNode, label: ReactNode, onSelect: () => void, opts?: { disabled?: boolean; hint?: string; phoneOnly?: boolean }) => (
    <DM.Item className={cx(itemClass, opts?.phoneOnly && "min-[640px]:hidden")} disabled={opts?.disabled} onSelect={onSelect}>
      {icon} <span className="flex-1">{label}</span>
      {opts?.hint ? <span className="text-xs text-ink-3">{opts.hint}</span> : null}
    </DM.Item>
  );
  const toggle = (label: string, key: PageOptionKey, on: boolean, disabled = false) => (
    <DM.CheckboxItem className={itemClass} checked={on} disabled={disabled} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => setOption(key, v === true)}>
      <span className="flex-1">{label}</span>
      <span aria-hidden className={cx("relative h-4 w-7 rounded-full transition-colors", on ? "bg-accent" : "bg-line-strong")}>
        <span className={cx("absolute top-1/2 size-3 -translate-y-1/2 rounded-full bg-white shadow-xs transition-[left]", on ? "left-3.5" : "left-0.5")} />
      </span>
    </DM.CheckboxItem>
  );
  const sep = <DM.Separator className="my-1 h-px bg-line" />;

  return (
    <>
      <VerifyBadge pageId={page.id} />
      <DM.Root onOpenChange={(o) => o && setWords(wordCount())}>
        <DM.Trigger asChild>
          <IconButton label="Page options" icon={<IconMore size={16} />} />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" sideOffset={4} collisionPadding={12} className={`${menuClass} w-[268px] max-h-[min(720px,calc(100dvh-24px))] overflow-y-auto`}>
            <DM.Label className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-ink-3">Style</DM.Label>
            <div role="radiogroup" aria-label="Font style" className="grid grid-cols-3 gap-1 px-1 pb-1">
              {STYLES.map(([key, label, stack]) => (
                <DM.Item
                  key={key}
                  role="radio"
                  aria-checked={opts.font === key}
                  disabled={opts.locked}
                  onSelect={(e) => (e.preventDefault(), setOption("font", key))}
                  className={cx(
                    "flex cursor-default flex-col items-center gap-0.5 rounded-sm py-1.5 outline-none transition-colors data-[disabled]:opacity-45 data-[highlighted]:bg-hover",
                    opts.font === key ? "bg-accent-soft text-ink data-[highlighted]:bg-accent-soft" : "text-ink-3",
                  )}
                >
                  <span style={{ fontFamily: stack }} className="text-xl">
                    Ag
                  </span>
                  <span className="text-xs">{label}</span>
                </DM.Item>
              ))}
            </div>
            <MoreFonts value={opts.font} disabled={opts.locked} onPick={(id) => setOption("font", id)} />
            {sep}
            {item(<IconLink size={15} />, "Copy link", () => void actions.copyLink())}
            {item(<IconArrowUpRight size={15} />, "Send…", () => openSend())}
            {item(<IconPlay size={15} />, "Present", () => router.push(`/p/${page.id}/present`), { hint: "Full screen" })}
            {canEdit && !copyOff ? item(<IconCopy size={15} />, "Duplicate", actions.duplicate) : null}
            {copyOff ? null : item(<IconCopy size={15} />, "Make a copy…", () => setDialog("copy"))}
            {item(<IconMeetings size={15} />, "New meeting", () => router.push(`/meetings?new=1&ctx=page:${page.id}`))}
            {item(<IconArrowUpRight size={15} />, "Move to…", () => setDialog("move"))}
            {item(<IconTrash size={15} />, "Move to Trash", actions.trash)}
            {sep}
            {toggle("Small text", "smallText", opts.smallText, opts.locked)}
            <div role="radiogroup" aria-label="Page width" className="grid grid-cols-3 gap-1 px-1 py-1">
              {WIDTHS.map(([key, label]) => (
                <DM.Item
                  key={key}
                  role="radio"
                  aria-checked={opts.width === key}
                  disabled={opts.locked}
                  onSelect={(e) => (e.preventDefault(), setOption("width", key))}
                  className={cx(
                    "flex h-7 cursor-default items-center justify-center rounded-sm text-sm font-medium outline-none transition-colors data-[disabled]:opacity-45 data-[highlighted]:bg-hover",
                    opts.width === key ? "bg-accent-soft text-ink data-[highlighted]:bg-accent-soft" : "text-ink-3",
                  )}
                >
                  {label}
                </DM.Item>
              ))}
            </div>
            {item(<IconSliders size={15} />, "Customize page", () => setDialog("customize"))}
            {sep}
            {toggle("Lock page", "locked", opts.locked)}
            <VerifyMenu pageId={page.id} notify={notify} />
            {/* The top-bar star is the canonical place; the menu entry is only for phones, where the star is hidden. */}
            {item(<IconStar size={15} />, fav ? "Remove from Favorites" : "Add to Favorites", toggleFav, { phoneOnly: true })}
            {sep}
            {item(<IconUndo size={15} />, "Undo", undoInEditor, { disabled: opts.locked, hint: /Mac/.test(typeof navigator === "undefined" ? "" : navigator.platform) ? "⌘Z" : "Ctrl+Z" })}
            {item(<IconClock size={15} />, "Page history", () => setDialog("history"))}
            {item(<IconActivity size={15} />, "Page analytics", openPageAnalytics) /* 5B */}
            <DM.Sub>
              <DM.SubTrigger className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                <IconEye size={15} /> <span className="flex-1">Comments</span> <IconChevronRight size={14} className="text-ink-3" />
              </DM.SubTrigger>
              <DM.Portal>
                <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} w-60`}>
                  {item(<IconEye size={15} />, "Open comments", () => window.dispatchEvent(new Event(COMMENTS_EVENT)))}
                  {toggle("Page comments", "showComments", opts.showComments)}
                  {toggle("Inline comments", "showInlineComments", opts.showInlineComments)}
                </DM.SubContent>
              </DM.Portal>
            </DM.Sub>
            {sep}
            {item(<IconUpload size={15} />, "Import Markdown", () => setDialog("import"), { disabled: opts.locked })}
            {item(<IconUpload size={15} />, "Import from Notion", openNotionImport, { disabled: opts.locked }) /* 5B */}
            {copyOff ? null : <DM.Sub>
              {/* Settings ▸ Security can limit export to owners and admins; the route refuses too. */}
              <DM.SubTrigger disabled={exportOff} className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                <IconDocument size={15} /> <span className="flex-1">Export</span>
                {exportOff ? <span className="text-xs text-ink-3">Owners and admins only</span> : <IconChevronRight size={14} className="text-ink-3" />}
              </DM.SubTrigger>
              <DM.Portal>
                <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} w-64`}>
                  <DM.Item className={itemClass} onSelect={() => (location.href = `/api/pages/${page.id}/export`)}>
                    <span className="flex flex-col py-1">
                      <span>Markdown</span>
                      <span className="text-sm text-ink-3">.md, or .zip with subpages</span>
                    </span>
                  </DM.Item>
                  <DM.Item className={itemClass} onSelect={() => window.open(`/p/${page.id}/print`, "_blank", "noopener")}>
                    <span className="flex flex-col py-1">
                      <span>PDF</span>
                      <span className="text-sm text-ink-3">Opens a print view; choose Save as PDF</span>
                    </span>
                  </DM.Item>
                  {/* 5B */}
                  <DM.Item className={itemClass} onSelect={() => (location.href = `/api/pages/${page.id}/export?format=html`)}>
                    <span className="flex flex-col py-1">
                      <span>HTML</span>
                      <span className="text-sm text-ink-3">.zip with subpages and images; opens offline</span>
                    </span>
                  </DM.Item>
                </DM.SubContent>
              </DM.Portal>
            </DM.Sub>}
            {item(<IconPage size={15} />, "Save as template", () => setDialog("template"))}
            {/* ponytail: no page notification settings yet; they come with the Inbox and alerts (7.8). */}
            {sep}
            <div className="flex flex-col gap-0.5 px-2.5 py-1.5 text-xs text-ink-3">
              <span className="num">Word count: {words.toLocaleString()}</span>
              {lastEdited ? (
                <span>
                  Last edited by {lastEdited.name ?? "someone"}, {formatWhen(lastEdited.at)}
                </span>
              ) : null}
            </div>
          </DM.Content>
        </DM.Portal>
      </DM.Root>

      {dialog === "move" ? (
        <Dialog open onOpenChange={close} title="Move to" description={`Move “${page.title || "Untitled"}” and its subpages.`}>
          <Destinations
            exclude={page.id}
            onSelect={async (d) => {
              const r = await movePage({ pageId: page.id, parentId: d.parentId, teamspaceId: d.teamspaceId });
              if (!r.ok) return notify(r.error);
              setDialog(null);
              notify(`Moved to ${d.label}`);
              router.refresh();
            }}
          />
        </Dialog>
      ) : null}
      {dialog === "copy" ? <MakeCopyDialog pageId={page.id} onClose={() => setDialog(null)} /> : null}
      {dialog === "import" ? <ImportDialog pageId={page.id} onClose={() => setDialog(null)} notify={notify} /> : null}
      {dialog === "template" ? <TemplateDialog page={page} onClose={() => setDialog(null)} notify={notify} /> : null}
      {dialog === "customize" ? <CustomizeDialog opts={opts} setOption={setOption} onClose={() => setDialog(null)} /> : null}
      <HistoryPanel pageId={page.id} open={dialog === "history"} onOpenChange={close} locked={opts.locked} />
      <PageAnalytics pageId={page.id} /* 5B */ />
      <NotionImport pageId={page.id} notify={notify} /* 5B */ />
    </>
  );
}

function CustomizeDialog({ opts, setOption, onClose }: { opts: ResolvedPageOptions; setOption: SetOption; onClose: () => void }) {
  const rows: [PageOptionKey & ("showBacklinks" | "showComments" | "showProperties"), string, string][] = [
    ["showBacklinks", "Backlinks", "Pages that link to this one, under the title."],
    ["showComments", "Page comments", "The comments button in the page header."],
    ["showProperties", "Property bar", "A table row's properties, under the title."],
  ];
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Customize page"
      description="Choose what this page shows. Your defaults are in Settings ▸ Pages."
      footer={
        <>
          <Button variant="ghost" onClick={() => rows.forEach(([k]) => setOption(k, null))}>
            Use my defaults
          </Button>
          <DialogClose asChild>
            <Button variant="primary">Done</Button>
          </DialogClose>
        </>
      }
    >
      <div className="flex flex-col">
        {rows.map(([key, label, hint]) => (
          <label key={key} className="flex items-start gap-3 border-b border-line py-3 last:border-b-0">
            <input type="checkbox" checked={opts[key]} onChange={(e) => setOption(key, e.target.checked)} className="mt-0.5 size-4 accent-(--color-accent)" />
            <span className="flex flex-col">
              <span className="text-base text-ink">{label}</span>
              <span className="text-sm text-ink-3">{hint}</span>
            </span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}

function ImportDialog({ pageId, onClose, notify }: { pageId: string; onClose: () => void; notify: Notify }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [dest, setDest] = useState<Destination & { key: string }>({ key: pageId, parentId: pageId, teamspaceId: null, label: "this page" });
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const body = new FormData();
      body.append("file", file!);
      if (dest.parentId) body.append("parentId", dest.parentId);
      else if (dest.teamspaceId) body.append("teamspaceId", dest.teamspaceId);
      const res = await fetch("/api/pages/import", { method: "POST", body }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { id?: string; count?: number; error?: string } | null;
      if (!res?.ok || !data?.id) return setError(data?.error ?? "Couldn't import the file. Try again.");
      onClose();
      notify(`Imported ${data.count} page${data.count === 1 ? "" : "s"}`);
      router.push(`/p/${data.id}`);
      router.refresh();
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Import"
      description="A Markdown file, or a .zip of them (folders become subpages), as PBS or Notion exports them."
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto self-center text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={!file || pending} onClick={submit}>
            {pending ? "Importing…" : `Import into ${dest.label}`}
          </Button>
        </>
      }
    >
      <input type="file" accept=".md,.markdown,.zip,text/markdown,application/zip" aria-label="File to import" onChange={(e) => (setFile(e.target.files?.[0] ?? null), setError(""))} className="text-sm text-ink-2 file:mr-3 file:h-8 file:rounded-sm file:border file:border-line-strong file:bg-surface-raised file:px-3 file:text-sm file:font-medium file:text-ink file:shadow-xs hover:file:bg-hover" />
      <p className="text-xs font-medium text-ink-3">Import into</p>
      <Destinations selected={dest.key} onSelect={(d) => setDest(d.parentId === pageId ? { ...d, label: "this page" } : d)} />
    </Dialog>
  );
}

function TemplateDialog({ page, onClose, notify }: { page: { id: string; title: string }; onClose: () => void; notify: Notify }) {
  const [name, setName] = useState(page.title || "Untitled");
  const [subpages, setSubpages] = useState(true);
  const [mine, setMine] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  useEffect(() => void listPageTemplates().then((t) => setMine(t.filter((x) => x.mine))), []);
  const existing = mine.find((t) => t.name.trim().toLowerCase() === name.trim().toLowerCase());
  const save = () =>
    start(async () => {
      const r = await savePageTemplate(page.id, { name, includeSubpages: subpages, replaceId: existing?.id ?? null });
      if (!r.ok) return setError(r.error);
      onClose();
      notify(existing ? `Template “${name.trim()}” updated` : `Saved “${name.trim()}” as a template`);
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Save as template"
      description="Everyone in the workspace can start a page from it under + ▸ Page. Pages made from it keep their own copy."
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="primary" onClick={save} disabled={pending}>
            {existing ? "Replace template" : "Save template"}
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), save())} className="flex flex-col gap-3">
        <Field label="Name" error={error}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus list="pbs-my-page-templates" />}
        </Field>
        <datalist id="pbs-my-page-templates">
          {mine.map((t) => (
            <option key={t.id} value={t.name} />
          ))}
        </datalist>
        {existing ? <p className="text-sm text-ink-2">You already have a template with this name. Saving replaces its content; pages made from it stay as they are.</p> : null}
        <label className="flex items-center gap-2 text-base text-ink-2">
          <input type="checkbox" checked={subpages} onChange={(e) => setSubpages(e.target.checked)} className="size-4 accent-(--color-accent)" />
          Include subpages
        </label>
      </form>
    </Dialog>
  );
}


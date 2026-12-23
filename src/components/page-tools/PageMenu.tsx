"use client";

/*
 * The page "⋯" menu, laid out like Notion's: style, page actions, display options, history and comments,
 * import/export/template, and a footer with the word count and the last edit. It owns the dialogs it opens.
 * Exported pieces (PageActions) can back the sidebar row menu too.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, useTransition, type ReactNode, useContext } from "react";
import { movePage, restorePage, trashPage } from "@/server/actions";
import { say } from "@/lib/say";
import { listPageTemplates, savePageTemplate } from "@/server/page-tools";
import { BASE_FONTS, MORE_FONTS, fontLabel } from "@/lib/page-fonts";
import { UNDO_EVENT } from "@/components/editor/CommentsButton";
import type { FontStyle, PageOptionKey, PageOptions, PageWidth, ResolvedPageOptions } from "@/lib/page-options";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import {
  IconCheck,
  IconChevronRight,
  IconClock,
  IconCopy,
  IconDocument,
  IconLink,
  IconMore,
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
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatNumber } from "@/lib/format";

const ImportSpreadsheetDialog = dynamic(() => import("@/components/database/ImportSpreadsheetDialog").then((m) => m.ImportSpreadsheetDialog), { ssr: false });
const DrivePicker = dynamic(() => import("@/components/drive/DrivePicker").then((m) => m.DrivePicker), { ssr: false });
import { googleConnected, useGoogleConnected } from "@/components/drive/google-connected";
import { clearDriveFolder, getPageDriveFolder, setPageDriveFolder, type OwnFolder } from "@/server/drive-folder-actions";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Destinations, type Destination } from "./Destinations";
import { ClientShellContext } from "@/components/shell/ClientContext";
import { HistoryPanel, useFormatWhen } from "./HistoryPanel";
import { PageAnalytics, openPageAnalytics } from "./Analytics"; // 5B
import { IconActivity, IconChevronDown, IconTable } from "@/components/ui/icons"; // 5B
import { SwitchTrack } from "@/components/ui/Switch";
import { useTrashConfirm } from "@/components/database/views/RowDialogs";
import { useCopy } from "@/lib/use-copy";

export type SetOption = <K extends PageOptionKey>(key: K, value: ResolvedPageOptions[K] | null) => void;
type Notify = (text: string, undo?: () => void) => void;

const WIDTHS: PageWidth[] = ["default", "wide", "full"];
const OVERRIDABLE = ["showBacklinks", "showComments", "showInlineComments", "showProperties"] as const;
const PHONE = "(width < 640px)";
// Sheet sizes, in px because rem follows the font-size setting. `!` because the phone sheet rule in globals.css sets the row min-height by density.
const ROW = "h-[48px] min-h-[48px]!";
const TILE =
  "flex min-h-[64px] cursor-default flex-col items-center justify-center gap-1 rounded-sm bg-hover px-1 py-2 text-center text-xs text-ink-2 outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-active data-[highlighted]:text-ink";
const STYLES = BASE_FONTS.map((b) => [b.id, b.stack] as [FontStyle, string]);

/** "More fonts": a searchable list, each name drawn in its own face (which is what makes the browser fetch that font). */
function MoreFonts({ value, disabled, onPick }: { value: string; disabled: boolean; onPick: (id: string) => void }) {
  const t = useTranslations("page.menu");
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
        className="flex h-8 cursor-default items-center justify-between rounded-sm px-2 text-sm max-sm:h-[48px] max-sm:px-1.5 max-sm:text-base text-ink-2 outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-hover"
      >
        <span>{t("moreFonts")}</span>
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
            placeholder={t("searchFonts")}
            aria-label={t("searchFonts")}
            className="h-7 rounded-sm border border-line-input max-sm:h-[44px] bg-transparent px-2 text-sm outline-none placeholder:text-ink-3 focus:border-accent"
          />
          <div role="radiogroup" aria-label={t("moreFonts")} className="max-h-56 overflow-y-auto">
            {groups.map(([g, l]) => (
              <div key={g}>
                <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-ink-3">{t(`fontGroup.${g}`)}</p>
                {l.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    role="radio"
                    aria-checked={value === x.id}
                    disabled={disabled}
                    onClick={() => onPick(x.id)}
                    style={{ fontFamily: x.stack }}
                    className={cx("flex h-8 w-full items-center rounded-sm px-2 text-left text-base max-sm:h-[44px] outline-none hover:bg-hover focus-visible:bg-hover disabled:opacity-45", value === x.id ? "bg-accent-soft text-ink" : "text-ink-2")}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
            ))}
            {groups.length ? null : <p className="px-2 py-2 text-sm text-ink-3">{t("noFont")}</p>}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Words in the page body as shown (the editor's text, split on whitespace). */
const wordCount = () => {
  const editors = [...document.querySelectorAll<HTMLElement>("[data-page-body] .bn-editor")];
  const text = (editors.length ? editors : [...document.querySelectorAll<HTMLElement>("[data-page-body]")]).map((e) => e.innerText).join(" ");
  return text.trim() ? text.trim().split(/\s+/).length : 0;
};

/** Undo in the editor: the same editor.undo() its Mod-Z runs. */
const undoInEditor = () => window.dispatchEvent(new Event(UNDO_EVENT));

/** Copy link, Move to Trash: shared with the sidebar row menu if it wants them. */
export function usePageActions(pageId: string, homeHref: string, notify: Notify) {
  const copy = useCopy();
  const t = useTranslations("page.menu");
  const router = useRouter();
  const [, start] = useTransition();
  return {
    copyLink: async () => {
      if (await copy(new URL(`/p/${pageId}`, location.origin).href)) notify(t("linkCopied"));
    },
    trash: (withSubItems = false) =>
      start(async () => {
        const r = await trashPage(pageId, withSubItems);
        if (!r.ok) return notify(r.error);
        router.push(homeHref);
        // The page menu goes away with the page, so the Undo is said by the shell.
        say(t("movedToTrash"), () =>
          start(async () => {
            const u = await restorePage(pageId);
            if (!u.ok) return say(u.error);
            say(t("restored"));
            router.push(`/p/${pageId}`);
          }),
        );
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
  overrides = {},
  hasProperties = false,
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
  /** This page's own (stored) options, to show "Reset to defaults" only when one is set. */
  overrides?: PageOptions;
  /** A table row: the property bar applies. */
  hasProperties?: boolean;
}) {
  const t = useTranslations("page.menu");
  const loc = useUserLocale();
  const when = useFormatWhen();
  const router = useRouter();
  const [dialog, setDialog] = useState<null | "move" | "import" | "csv" | "template" | "history" | "copy">(null);
  const [words, setWords] = useState(0);
  const isClient = useContext(ClientShellContext); // PRD 7.6: page history doesn't exist for clients
  const googleOn = useGoogleConnected(); // no Google connection: no Drive entries, no Drive call
  const [drivePick, setDrivePick] = useState(false);
  const [ownDrive, setOwnDrive] = useState<OwnFolder>(null); // this page's own Drive folder (GW-5), read when the menu opens
  useEffect(() => {
    const open = () => setDialog("history");
    window.addEventListener(OPEN_HISTORY_EVENT, open);
    return () => window.removeEventListener(OPEN_HISTORY_EVENT, open);
  }, []);
  const actions = usePageActions(page.id, homeHref, notify);
  const confirmTrash = useTrashConfirm(); // TB-17: a row with sub-items asks first
  const close = (o: boolean) => !o && setDialog(null);
  // Under 640 px the menu is a bottom sheet (globals.css "Phones"): the same entries, grouped, with 48 px rows.
  const phone = useSyncExternalStore(
    (cb) => {
      const m = matchMedia(PHONE);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => matchMedia(PHONE).matches,
    () => false,
  );
  const row = phone ? cx(itemClass, ROW) : itemClass;
  type Entry = { icon: ReactNode; label: string; run: () => void; disabled?: boolean; hint?: string };
  // Hints are keyboard and pointer notes, and icons would leave the switch rows ragged: the sheet shows neither.
  const item = (e: Entry, className?: string) => (
    <DM.Item key={e.label} className={cx(row, className)} disabled={e.disabled} onSelect={e.run}>
      {phone ? null : e.icon} <span className="flex-1">{e.label}</span>
      {e.hint && !phone ? <span className="text-xs text-ink-3">{e.hint}</span> : null}
    </DM.Item>
  );
  const tile = (e: Entry) => (
    <DM.Item className={TILE} disabled={e.disabled} onSelect={e.run}>
      {e.icon}
      <span>{e.label}</span>
    </DM.Item>
  );
  const toggle = (label: string, key: PageOptionKey, on: boolean, disabled = false) => (
    <DM.CheckboxItem className={row} checked={on} disabled={disabled} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => setOption(key, v === true)}>
      <span className="flex-1">{label}</span>
      <SwitchTrack on={on} />
    </DM.CheckboxItem>
  );
  const sep = <DM.Separator className="my-1 h-px bg-line" />;
  const label = (text: string) => <DM.Label className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-ink-3 max-sm:pt-2 max-sm:font-normal">{text}</DM.Label>;

  // Every entry once; the two layouts below only order them.
  const copyLink: Entry = { icon: <IconLink size={phone ? 18 : 15} />, label: t("copyLink"), run: () => void actions.copyLink() };
  const send: Entry = { icon: <IconArrowUpRight size={phone ? 18 : 15} />, label: t("send"), run: () => openSend() };
  const present: Entry = { icon: <IconPlay size={phone ? 18 : 15} />, label: t("present"), run: () => router.push(`/p/${page.id}/present`), hint: t("fullScreen") };
  const favorite: Entry = { icon: <IconStar size={phone ? 18 : 15} />, label: fav ? t("unfavorite") : t("favorite"), run: toggleFav };
  const duplicate = copyOff ? null : item({ icon: <IconCopy size={15} />, label: t("duplicate"), run: () => setDialog("copy") });
  const moveTo = item({ icon: <IconArrowUpRight size={15} />, label: t("moveToEntry"), run: () => setDialog("move") });
  const trash: Entry = { icon: <IconTrash size={15} />, label: t("trash"), run: () => void confirmTrash.ask([page.id], actions.trash) };
  const fonts = (
    <>
      <div role="radiogroup" aria-label={t("fontStyle")} className="grid grid-cols-3 gap-1 px-1 pb-1">
        {STYLES.map(([key, stack]) => (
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
            <span className="text-xs">{t(`font.${key}`)}</span>
          </DM.Item>
        ))}
      </div>
      <MoreFonts value={opts.font} disabled={opts.locked} onPick={(id) => setOption("font", id)} />
    </>
  );
  const smallText = toggle(t("smallText"), "smallText", opts.smallText, opts.locked);
  const width = (
    <div role="radiogroup" aria-label={t("pageWidth")} className="grid grid-cols-3 gap-1 px-1 py-1">
      {WIDTHS.map((key) => (
        <DM.Item
          key={key}
          role="radio"
          aria-checked={opts.width === key}
          disabled={opts.locked}
          onSelect={(e) => (e.preventDefault(), setOption("width", key))}
          className={cx(
            "flex h-7 cursor-default items-center justify-center rounded-sm text-sm font-medium outline-none transition-colors data-[disabled]:opacity-45 data-[highlighted]:bg-hover max-sm:h-[44px]",
            opts.width === key ? "bg-accent-soft text-ink data-[highlighted]:bg-accent-soft" : "text-ink-3",
          )}
        >
          {t(`width.${key}`)}
        </DM.Item>
      ))}
    </div>
  );
  const show = (
    <>
      {toggle(t("backlinks"), "showBacklinks", opts.showBacklinks)}
      {toggle(t("commentsButton"), "showComments", opts.showComments)}
      {toggle(t("inlineComments"), "showInlineComments", opts.showInlineComments)}
      {hasProperties ? toggle(t("propertyBar"), "showProperties", opts.showProperties) : null}
      {OVERRIDABLE.some((k) => overrides[k] !== undefined) ? item({ icon: <IconUndo size={15} />, label: t("reset"), run: () => OVERRIDABLE.forEach((k) => setOption(k, null)) }) : null}
    </>
  );
  /* While locked the top bar shows an "Unlock" button, so the toggle waits until then. */
  const lock = opts.locked && canEdit ? null : toggle(t("lockPage"), "locked", opts.locked);
  const history = (
    <>
      {item({ icon: <IconUndo size={15} />, label: t("undo"), run: undoInEditor, disabled: opts.locked, hint: /Mac/.test(typeof navigator === "undefined" ? "" : navigator.platform) ? "⌘Z" : "Ctrl+Z" })}
      {isClient ? null : item({ icon: <IconClock size={15} />, label: t("pageHistory"), run: () => setDialog("history") })}
      {item({ icon: <IconActivity size={15} />, label: t("pageAnalytics"), run: openPageAnalytics }) /* 5B */}
    </>
  );
  const imports: Entry[] = [
    { icon: <IconDocument size={15} />, label: "Markdown", run: () => setDialog("import") },
    { icon: <IconTable size={15} />, label: "CSV", run: () => setDialog("csv") },
  ];
  // Settings ▸ Security can limit export to owners and admins; the route refuses too.
  const exports: (Entry & { note: string })[] = [
    { icon: null, label: "Markdown", note: t("markdownNote"), run: () => (location.href = `/api/pages/${page.id}/export`) },
    { icon: null, label: "PDF", note: t("pdfNote"), run: () => window.open(`/p/${page.id}/print`, "_blank", "noopener") },
    { icon: null, label: "HTML", note: t("htmlNote"), run: () => (location.href = `/api/pages/${page.id}/export?format=html`) /* 5B */ },
  ];
  const template = item({ icon: <IconPage size={15} />, label: t("saveAsTemplate"), run: () => setDialog("template") });
  const driveRows = canEdit && googleOn ? (
    <>
      {item({ icon: <ServiceLogo id="google_drive" size={16} decorative />, label: t("useDriveFolder"), run: () => setDrivePick(true) })}
      {ownDrive
        ? item({
            icon: <ServiceLogo id="google_drive" size={16} decorative />,
            label: t("removeDriveFolder"),
            run: async () => {
              const r = await clearDriveFolder({ pageId: page.id });
              if (!r.ok) return notify(r.error);
              setOwnDrive(null);
              notify(t("driveRemoved"));
            },
          })
        : null}
    </>
  ) : null;
  const footer = (
    <div className="flex flex-col gap-0.5 px-2.5 py-1.5 text-xs text-ink-3">
      <span className="num">{t("wordCount", { count: formatNumber(words, loc, browserToday().locale) })}</span>
      {lastEdited ? (
        <span>
          {t("lastEdited", { name: lastEdited.name ?? t("someone"), when: when(lastEdited.at) })}
        </span>
      ) : null}
    </div>
  );

  return (
    <>
      <DM.Root
        onOpenChange={(o) => {
          if (!o) return;
          setWords(wordCount());
          if (canEdit) void googleConnected().then(async (on) => { const r = on ? await getPageDriveFolder(page.id) : null; if (r?.ok) setOwnDrive(r.data); });
        }}
      >
        <DM.Trigger asChild>
          <IconButton label={t("options")} icon={<IconMore size={16} />} />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" sideOffset={4} collisionPadding={12} className={`${menuClass} w-[268px] max-h-[min(720px,calc(100dvh-24px))] overflow-y-auto`}>
            {phone ? (
              <>
                <div className="grid grid-cols-4 gap-1 px-1 pt-1">
                  {tile(favorite)}
                  {tile(copyLink)}
                  {tile(send)}
                  {tile(present)}
                </div>
                {sep}
                {label(t("section.style"))}
                {fonts}
                {smallText}
                {width}
                {sep}
                {label(t("section.page"))}
                {duplicate}
                {moveTo}
                {lock}
                {template}
                {driveRows}
                {sep}
                {label(t("section.show"))}
                {show}
                {sep}
                {label(t("section.history"))}
                {history}
                {sep}
                {/* Plain rows: a submenu inside a sheet is a second sheet. Each row names its direction. */}
                {label(t("section.importExport"))}
                {imports.map((e) => item({ ...e, label: t("importAs", { format: e.label }), disabled: opts.locked }))}
                {copyOff ? null : exports.map((e) => item({ ...e, label: t("exportAs", { format: e.label }), disabled: exportOff }))}
                {exportOff && !copyOff ? <p className="px-2.5 pb-1 text-xs text-ink-3">{t("adminsOnly")}</p> : null}
                {sep}
                {item(trash, "text-danger-ink! data-[highlighted]:text-danger-ink!")}
              </>
            ) : (
              <>
                {label(t("section.style"))}
                {fonts}
                {sep}
                {item(copyLink)}
                {item(send)}
                {item(present)}
                {duplicate}
                {moveTo}
                {item(trash)}
                {sep}
                {smallText}
                {width}
                {show}
                {sep}
                {lock}
                {/* The top-bar star is the canonical place; the menu entry is only for phones, where the star is hidden. */}
                {item(favorite, "min-[640px]:hidden")}
                {sep}
                {history}
                {sep}
                <DM.Sub>
                  <DM.SubTrigger disabled={opts.locked} className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                    <IconUpload size={15} /> <span className="flex-1">{t("import")}</span>
                    <IconChevronRight size={14} className="text-ink-3" />
                  </DM.SubTrigger>
                  <DM.Portal>
                    <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} w-48`}>
                      {imports.map((e) => (
                        <DM.Item key={e.label} className={itemClass} onSelect={e.run}>
                          {e.icon} {e.label}
                        </DM.Item>
                      ))}
                    </DM.SubContent>
                  </DM.Portal>
                </DM.Sub>
                {copyOff ? null : (
                  <DM.Sub>
                    <DM.SubTrigger disabled={exportOff} className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                      <IconDocument size={15} /> <span className="flex-1">{t("export")}</span>
                      {exportOff ? <span className="text-xs text-ink-3">{t("adminsOnly")}</span> : <IconChevronRight size={14} className="text-ink-3" />}
                    </DM.SubTrigger>
                    <DM.Portal>
                      <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} w-64`}>
                        {exports.map((e) => (
                          <DM.Item key={e.label} className={itemClass} onSelect={e.run}>
                            <span className="flex flex-col py-1">
                              <span>{e.label}</span>
                              <span className="text-sm text-ink-3">{e.note}</span>
                            </span>
                          </DM.Item>
                        ))}
                      </DM.SubContent>
                    </DM.Portal>
                  </DM.Sub>
                )}
                {template}
                {driveRows}
                {/* ponytail: no page notification settings yet; they come with the Inbox and alerts (7.8). */}
              </>
            )}
            {sep}
            {footer}
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      {confirmTrash.dialog}

      {dialog === "move" ? (
        <Dialog open onOpenChange={close} title={t("moveTo")} description={t("moveNote", { title: page.title || t("untitled") })}>
          <Destinations
            exclude={page.id}
            onSelect={async (d) => {
              const r = await movePage({ pageId: page.id, parentId: d.parentId, teamspaceId: d.teamspaceId });
              if (!r.ok) return notify(r.error);
              setDialog(null);
              notify(t("movedTo", { place: d.label }));
              router.refresh();
            }}
          />
        </Dialog>
      ) : null}
      {drivePick ? (
        <DrivePicker
          open
          onOpenChange={setDrivePick}
          mode="folder"
          title={t("chooseDriveFolder")}
          pageId={page.id}
          onPick={async (p) => {
            const r = await setPageDriveFolder({ pageId: page.id, folder: { id: p.id } });
            if (!r.ok) return notify(r.error);
            setOwnDrive(r.data);
            notify(t("driveSet"));
          }}
        />
      ) : null}
      {dialog === "copy" ? <MakeCopyDialog pageId={page.id} onClose={() => setDialog(null)} /> : null}
      {dialog === "csv" ? <ImportSpreadsheetDialog open onOpenChange={(o) => !o && setDialog(null)} parentId={page.id} /> : null}
      {dialog === "import" ? <ImportDialog pageId={page.id} onClose={() => setDialog(null)} notify={notify} /> : null}
      {dialog === "template" ? <TemplateDialog page={page} onClose={() => setDialog(null)} notify={notify} /> : null}
      <HistoryPanel pageId={page.id} open={dialog === "history"} onOpenChange={close} locked={opts.locked} canRestore={canEdit} />
      <PageAnalytics pageId={page.id} /* 5B */ />
    </>
  );
}

function ImportDialog({ pageId, onClose, notify }: { pageId: string; onClose: () => void; notify: Notify }) {
  const t = useTranslations("page.import");
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [dest, setDest] = useState<Destination & { key: string }>({ key: pageId, parentId: pageId, teamspaceId: null, label: t("thisPage") });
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
      if (!res?.ok || !data?.id) return setError(data?.error ?? t("failed"));
      onClose();
      notify(t("imported", { count: data.count ?? 0 }));
      router.push(`/p/${data.id}`);
      router.refresh();
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("title")}
      description={t("note")}
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto self-center text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button variant="primary" disabled={!file || pending} onClick={submit}>
            {pending ? t("importing") : t("importInto", { place: dest.label })}
          </Button>
        </>
      }
    >
      <input type="file" accept=".md,.markdown,.zip,text/markdown,application/zip" aria-label={t("file")} onChange={(e) => (setFile(e.target.files?.[0] ?? null), setError(""))} className="text-sm text-ink-2 file:mr-3 file:h-8 file:rounded-sm file:border file:border-line-strong file:bg-surface-raised file:px-3 file:text-sm file:font-medium file:text-ink file:shadow-xs hover:file:bg-hover" />
      <p className="text-xs font-medium text-ink-3">{t("into")}</p>
      <Destinations selected={dest.key} onSelect={(d) => setDest(d.parentId === pageId ? { ...d, label: t("thisPage") } : d)} />
    </Dialog>
  );
}

function TemplateDialog({ page, onClose, notify }: { page: { id: string; title: string }; onClose: () => void; notify: Notify }) {
  const t = useTranslations("page.template");
  const [name, setName] = useState(page.title || "Untitled");
  const [subpages, setSubpages] = useState(true);
  const [mine, setMine] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  useEffect(() => void listPageTemplates().then((all) => setMine(all.filter((x) => x.mine))), []);
  const existing = mine.find((m) => m.name.trim().toLowerCase() === name.trim().toLowerCase());
  const save = () =>
    start(async () => {
      const r = await savePageTemplate(page.id, { name, includeSubpages: subpages, replaceId: existing?.id ?? null });
      if (!r.ok) return setError(r.error);
      onClose();
      notify(existing ? t("updated", { name: name.trim() }) : t("saved", { name: name.trim() }));
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("title")}
      description={t("note")}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button variant="primary" onClick={save} disabled={pending}>
            {existing ? t("replace") : t("save")}
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), save())} className="flex flex-col gap-3">
        <Field label={t("name")} error={error}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus list="pbs-my-page-templates" />}
        </Field>
        <datalist id="pbs-my-page-templates">
          {mine.map((m) => (
            <option key={m.id} value={m.name} />
          ))}
        </datalist>
        {existing ? <p className="text-sm text-ink-2">{t("exists")}</p> : null}
        <label className="flex items-center gap-2 text-base text-ink-2">
          <input type="checkbox" checked={subpages} onChange={(e) => setSubpages(e.target.checked)} className="size-4 accent-(--color-accent)" />
          {t("subpages")}
        </label>
      </form>
    </Dialog>
  );
}


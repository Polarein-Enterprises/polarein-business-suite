"use client";

import { useTranslations } from "next-intl";
import type { LinkLevel } from "@/lib/access";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Popover as RP } from "radix-ui";
import { createPortal } from "react-dom";
import { Fragment, useEffect, useRef, useState, useTransition, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { restorePage, setFavorite, updatePageMeta } from "@/server/actions";
import { setPageCover, updatePageOptions } from "@/server/page-tools";
import { fontStack } from "@/lib/page-fonts";
import { patchPageOptions, resolvePageOptions, type PageOptions } from "@/lib/page-options";
import { Button, IconButton } from "@/components/ui/Button";
import { IconCommand, IconLock } from "@/components/ui/icons";
import { FavStar } from "@/components/page/FavStar";
import { SHORTCUTS_EVENT } from "@/lib/shortcuts";
import { ReckonBadge } from "@/modules/reckon/ReckonBadge"; // Reckon: src/modules/reckon/README.md
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { useAtMention } from "@/components/ui/AtMention";
import { notifyTextMentions } from "@/server/mention-actions";
import { CoverHero, HeroControls, PageCover, randomGalleryCover, type CoverValue } from "@/components/page-tools/Cover";
import { COMMENTS_EVENT, CommentsButton } from "@/components/editor/CommentsButton";
import { PageMenu, type SetOption } from "@/components/page-tools/PageMenu";
import { PagePresence } from "@/components/page-tools/PagePresence";
import { PageFollow } from "@/components/page-tools/PageFollow";
import { PageStats, gapMeta, headerGapRow, headerHoverGroup } from "@/components/page-tools/PageStats";
import { PAGE_BAR_ID } from "@/components/shell/Shell";
import { SELECT_ALL_BLOCKS_EVENT, titleStep } from "@/lib/select-all";
import { shareTitle, useLiveTitle } from "@/lib/live-page";
import { AudienceBanner } from "@/components/share/AudienceBanner";
import { PublicBanner, ShareButton } from "@/components/share/SharePopover";
import { SendHost } from "@/components/share/SendDialog";
import { atLeast, type Level } from "@/lib/access";
import { EditorSkeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { PageModeProvider, PageModeToggle, usePageMode } from "./PageMode";

// A locked page's body is also made inert below; below Can edit (7.6) the editor is read-only instead, so
// people at Can comment can still select text and comment.
const Editor = dynamic(() => import("./Editor"), { ssr: false, loading: () => <SkeletonGroup><EditorSkeleton /></SkeletonGroup> }) as ComponentType<{ pageId: string; userName: string; readOnly?: boolean; level?: Level }>;

type Crumb = { id: string; title: string; iconEmoji: string | null };
const EMOJIS = "📄 📝 📌 📎 📁 🗂️ 📊 📈 📅 ✅ ☑️ 🎯 🚀 💡 🔥 ⭐ 🏢 👥 🤝 💬 📞 🧾 💰 🛠️ ⚙️ 🔒 🧪 🎨 🖼️ 🧭 🏭 📦 🚚 🗓️ 📣 👋".split(" ");

function Crumbs({ home, crumbs, title }: { home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string }; crumbs: Crumb[]; title: string }) {
  const t = useTranslations("page.view");
  const sep = <span className="shrink-0 text-ink-4">/</span>;
  // Phones: one line that truncates, without the page's own title (the top bar shows it).
  return (
    <nav aria-label="Breadcrumb" className="-ml-1 flex min-w-0 items-center gap-0.5 text-sm text-ink-3 min-[768px]:flex-wrap">
      {home.name ? (
        <Link href={home.href} className="inline-flex min-w-0 max-w-48 items-center gap-1 rounded-xs px-1 py-0.5 transition-colors hover:bg-hover hover:text-ink">
          <TeamspaceIcon emoji={home.iconEmoji} url={home.iconUrl} size={14} />
          <span className="truncate">{home.name}</span>
        </Link>
      ) : null}
      {crumbs.map((c, i) => (
        <Fragment key={c.id}>
          {i || home.name ? sep : null}
          <Link href={`/p/${c.id}`} className="inline-flex min-w-0 max-w-48 items-center gap-1 rounded-xs px-1 py-0.5 transition-colors hover:bg-hover hover:text-ink">
            {c.iconEmoji ? <span className="shrink-0 leading-none">{c.iconEmoji}</span> : null}
            <span className="truncate">{c.title || t("untitled")}</span>
          </Link>
        </Fragment>
      ))}
      <span className="contents max-[767px]:hidden">
        {sep}
        <span aria-current="page" className="max-w-48 truncate px-1 text-ink-2">
          {title || t("untitled")}
        </span>
      </span>
    </nav>
  );
}

function IconPicker({ value, onChange, disabled }: { value: string | null; onChange: (v: string | null) => void; disabled?: boolean }) {
  const t = useTranslations("page.view");
  const [open, setOpen] = useState(false);
  const pick = (v: string | null) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <RP.Root open={open} onOpenChange={(o) => setOpen(o && !disabled)}>
      <RP.Trigger asChild>
        {value ? (
          <button type="button" aria-label={t("changeIcon")} disabled={disabled} className="w-fit rounded-md text-page-icon transition-colors hover:bg-hover disabled:hover:bg-transparent">
            {value}
          </button>
        ) : (
          <Button variant="ghost" size="sm" className="-ml-2.5 w-fit text-ink-3! hover:text-ink!">
            {t("addIcon")}
          </Button>
        )}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={6} className="pop-in z-50 w-72 rounded-md bg-overlay p-2 shadow-md">
          <div className="grid grid-cols-8 gap-1">
            {EMOJIS.map((e) => (
              <button key={e} type="button" onClick={() => pick(e)} className="grid size-8 place-items-center rounded-sm text-lg transition-colors hover:bg-hover">
                {e}
              </button>
            ))}
          </div>
          {value ? (
            <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => pick(null)}>
              {t("removeIcon")}
            </Button>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** Pages that link to this one, under the title (Notion's backlinks). */
function Backlinks({ links }: { links: { id: string; title: string; iconEmoji: string | null }[] }) {
  const t = useTranslations("page.view");
  const [open, setOpen] = useState(false);
  if (!links.length) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="-ml-1.5 w-fit rounded-sm px-1.5 py-0.5 text-ink-3 num transition-colors hover:bg-hover hover:text-ink-2">
        {t("backlinks", { count: links.length })}
      </button>
      {open ? (
        <ul className="flex flex-col gap-0.5 border-l border-line pl-2">
          {links.map((l) => (
            <li key={l.id} className="min-w-0">
              <Link href={`/p/${l.id}`} className="block truncate rounded-sm px-1.5 py-0.5 text-ink-2 transition-colors hover:bg-hover hover:text-ink">
                {l.iconEmoji ? `${l.iconEmoji} ` : ""}
                {l.title || t("untitled")}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Deep links to a block (/p/<id>#<block id>): once the editor has the block, scroll to it and flash an outline.
 * Waits up to 8 s for the body to sync; runs again when the hash changes on the same page.
 */
function useBlockHash() {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const go = () => {
      clearInterval(timer);
      const id = decodeURIComponent(location.hash.slice(1));
      if (!/^[\w-]{1,64}$/.test(id)) return;
      let tries = 0;
      timer = setInterval(() => {
        const el = document.querySelector<HTMLElement>(`[data-page-body] .bn-block-outer[data-id="${CSS.escape(id)}"] > .bn-block`);
        if (!el && ++tries < 80) return;
        clearInterval(timer);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.animate([{ outline: "2px solid var(--accent-mark)", outlineOffset: "4px", borderRadius: "4px" }, { outline: "2px solid transparent", outlineOffset: "4px", borderRadius: "4px" }], { duration: 2400, easing: "ease-out" });
      }, 100);
    };
    go();
    window.addEventListener("hashchange", go);
    return () => {
      clearInterval(timer);
      window.removeEventListener("hashchange", go);
    };
  }, []);
}

/**
 * Under 640px the page's Comments, Share and ••• sit in the app's sticky top bar (the slot in Shell's TopBar), and
 * Locked, View/Edit and "N views" in the gap row above the title. Returns that slot, or null on wider screens.
 */
function usePhoneBar() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const mq = window.matchMedia("(width < 640px)");
    const read = () => setSlot(mq.matches ? document.getElementById(PAGE_BAR_ID) : null);
    read();
    mq.addEventListener("change", read);
    return () => mq.removeEventListener("change", read);
  }, []);
  return slot;
}

/** Font style, small text and full width as the editor's own variables (globals.css `.pbs-editor`). */
function pageStyle(font: PageOptions["font"], small: boolean | undefined): CSSProperties {
  const style: Record<string, string> = {};
  const stack = fontStack(font);
  if (stack) style["--font-editor"] = style["--font-headings"] = stack;
  // ponytail: small text is the global size (14 px under the 16 px body), so it ignores an Editor font size set in Settings.
  if (small) style["--fs-editor"] = "var(--fs-global, 14px)";
  return style as CSSProperties;
}

function PageViewInner({
  page,
  home,
  crumbs,
  isFavorite,
  userName,
  options: initialOptions = {},
  defaults = {},
  cover: initialCover = { url: null, position: 50 },
  backlinks = [],
  lastEdited = null,
  properties,
  level = "edit",
  publicLink = null,
  exportOff = false,
  copyOff = false,
  titleLock,
  titleAdornment,
}: {
  page: { id: string; title: string; iconEmoji: string | null; inTrash: boolean };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  userName: string;
  /** The page's own options (sparse) and the person's defaults from Settings ▸ Pages (src/lib/page-options.ts). */
  options?: PageOptions;
  defaults?: PageOptions;
  cover?: CoverValue;
  backlinks?: { id: string; title: string; iconEmoji: string | null }[];
  lastEdited?: { name: string | null; at: string } | null;
  /** A table row's property bar, shown under the title unless the page hides it. */
  properties?: ReactNode;
  /** The row's title is derived from the table's title column or template: read-only here; `raw` is the unformatted values to show instead. */
  titleLock?: { from: string; raw: string | null };
  /** Sits right after the title, on its first line (a row's Repeat button). */
  titleAdornment?: ReactNode;
  /** My access (7.6): below edit the page is read-only; comment keeps commenting. */
  level?: Level;
  /** The live public link's level, for the "anyone with the link" banner (7.6.12). */
  publicLink?: LinkLevel | null;
  /** Export is limited to owners and admins (Settings ▸ Security) and I'm neither. */
  exportOff?: boolean;
  /** 7.1: the page turned off download, print and copy for viewers and commenters, and I am one. */
  copyOff?: boolean;
}) {
  const t = useTranslations("page.view");
  const router = useRouter();
  const [title, setTitle] = useState(page.title);
  const [icon, setIcon] = useState(page.iconEmoji);
  const [fav, setFav] = useState(isFavorite);
  const [raw, setRaw] = useState(initialOptions);
  const [cover, setCover] = useState(initialCover);
  const [coverSlot, setCoverSlot] = useState<HTMLDivElement | null>(null);
  const [, start] = useTransition();
  const { editing } = usePageMode();
  const { status, show } = useUndo();
  const bar = usePhoneBar();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const opts = resolvePageOptions(raw, defaults);

  // Grow the title box with its text.
  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [title, opts.font, opts.width, opts.heroPos, coverSlot]);

  useLiveTitle(page.id, setTitle); // 7.4: someone else renamed the page
  const saveTitle = (v: string) => {
    setTitle(v);
    shareTitle(page.id, v);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => start(async () => void (await updatePageMeta(page.id, { title: v }))), 500);
  };

  const setOption: SetOption = (key, value) => {
    setRaw((r) => patchPageOptions(r, { [key]: value }));
    start(async () => {
      const r = await updatePageOptions(page.id, { [key]: value });
      if (!r.ok) show(r.error);
    });
  };
  const changeCover = (patch: { coverUrl?: string | null; coverPosition?: number }) => {
    setCover((c) => ({ url: patch.coverUrl !== undefined ? patch.coverUrl : c.url, position: patch.coverUrl !== undefined ? 50 : (patch.coverPosition ?? c.position) }));
    start(async () => {
      const r = await setPageCover(page.id, patch);
      if (!r.ok) show(r.error);
    });
  };
  const toggleFav = () => {
    setFav(!fav);
    start(async () => void (await setFavorite(page.id, !fav)));
  };
  useBlockHash();

  const addComment = () => {
    if (!opts.showComments && atLeast(level, "edit")) setOption("showComments", true);
    window.dispatchEvent(new Event(COMMENTS_EVENT)); // the editor's comments panel listens for this
  };

  if (page.inTrash)
    return (
      <div className="mx-auto flex max-w-[720px] flex-col gap-4">
        <h1 className="text-page-title font-bold">{page.title || t("untitled")}</h1>
        <p className="text-base text-ink-2">{t("inTrash")}</p>
        <Button variant="primary" className="w-fit" onClick={() =>
            start(async () => {
              const r = await restorePage(page.id);
              if (!r.ok) show(r.error);
              router.refresh();
            })
          }>
          {t("restore")}
        </Button>
        <UndoStatus status={status} toast />
      </div>
    );

  const width = { default: "max-w-[720px]", wide: "max-w-[960px]", full: "max-w-none" }[opts.width];
  const canEdit = atLeast(level, "edit");
  const locked = opts.locked || !canEdit || !editing; // Present is read-only too (PageMode.tsx)
  // "@" in the title offers people; a picked person is told once per page title.
  const at = useAtMention({ ref: titleRef, set: saveTitle, off: locked || Boolean(titleLock), onPick: (p, text) => void notifyTextMentions({ pageId: page.id, field: "title", userIds: [p.id], text }).catch(() => {}) });
  const lockedButton =
    opts.locked && canEdit ? (
      <Button variant="ghost" size="sm" icon={<IconLock size={14} />} onClick={() => setOption("locked", false)} title={t("unlockHint")}>
        {t("locked")}
      </Button>
    ) : null;
  const pageMenu = <PageMenu page={{ id: page.id, title }} homeHref={home.href} opts={opts} setOption={setOption} fav={fav} toggleFav={toggleFav} lastEdited={lastEdited} notify={show} exportOff={exportOff} copyOff={copyOff} canEdit={canEdit} overrides={raw} hasProperties={Boolean(properties)} />;
  return (
    <div
      className={cx("flex flex-col", copyOff && "select-none")}
      style={pageStyle(opts.font, opts.smallText)}
      data-page-font={opts.font}
      // 7.1: with download, print and copy off the browser's copy and cut are refused here (the server refuses export, print and Make a copy).
      onCopy={copyOff ? (e) => e.preventDefault() : undefined}
      onCut={copyOff ? (e) => e.preventDefault() : undefined}
      onDragStart={copyOff ? (e) => e.preventDefault() : undefined}
    >
      <div className={cx("mx-auto flex w-full items-center gap-2 max-sm:-my-1", width)}>
        <Crumbs home={home} crumbs={crumbs} title={title} />
        {/* Phones (`bar`): only the access note and presence stay here; the rest is in the top bar and the gap row. `max-sm:hidden` keeps them from flashing here before hydration. */}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {bar ? null : <span className="contents max-sm:hidden">{lockedButton}</span>}
          {canEdit ? null : <span className="text-sm text-ink-3">{level === "comment" ? t("canComment") : t("viewOnly")}</span>}
          {bar ? null : (
            <span className="contents max-sm:hidden">
              {canEdit ? <PageStats pageId={page.id} /> : null}
              <PageModeToggle />
              <ShareButton pageId={page.id} />
            </span>
          )}
          <PagePresence pageId={page.id} />
          <PageFollow pageId={page.id} notify={show} />
          {/* Phones: Favorites and Send live in the ⋯ menu. */}
          <span className="contents max-sm:hidden">
            <SendHost pageId={page.id} notify={show} />
            <IconButton data-tour="page-star" label={fav ? t("unfavorite") : t("favorite")} icon={<FavStar on={fav} />} onClick={toggleFav} />
            {bar ? null : (
              <>
                {opts.showComments ? <CommentsButton /> : null}
                <IconButton label={t("shortcuts")} icon={<IconCommand size={16} />} onClick={() => window.dispatchEvent(new Event(SHORTCUTS_EVENT))} />
                {pageMenu}
              </>
            )}
          </span>
        </span>
        {bar
          ? createPortal(
              <>
                {opts.showComments ? <CommentsButton bar /> : null}
                <ShareButton pageId={page.id} compact />
                {pageMenu}
              </>,
              bar,
            )
          : null}
      </div>
      {publicLink ? (
        <div className={cx("mx-auto mt-3 w-full", width)}>
          <PublicBanner level={publicLink} />
        </div>
      ) : null}
      <div className={cx("mx-auto mt-3 w-full empty:hidden", width)}>
        <AudienceBanner pageId={page.id} />
      </div>
      {cover.url ? (
        <div className="mt-4">
          <PageCover
            pageId={page.id}
            cover={cover}
            locked={locked}
            onChange={changeCover}
            slotRef={setCoverSlot}
            heroControls={opts.heroPos ? <HeroControls pos={opts.heroPos} onChange={(p) => setOption("heroPos", p)} /> : null}
          />
        </div>
      ) : null}
      <article className={cx("mx-auto flex w-full flex-col gap-4 max-sm:gap-3", width)}>
        <header className={cx("group/header relative flex flex-col gap-3 max-[767px]:pointer-coarse:pl-3", cover.url && "pt-2")}>
          {/* The gap between the breadcrumb row and the title: always there (28px, 44px on touch), so nothing in it adds a line. */}
          <div className={headerGapRow}>
          <div className={headerHoverGroup}>
          {locked ? (
            atLeast(level, "comment") && !opts.locked && !opts.showComments ? (
                <Button variant="ghost" size="sm" className="text-ink-3! hover:text-ink!" onClick={addComment}>
                  {t("addComment")}
                </Button>
            ) : null
          ) : (
            <>
              {icon ? null : (
                <span className="ml-2.5">
                  <IconPicker value={null} onChange={(v) => (setIcon(v), start(async () => void (await updatePageMeta(page.id, { iconEmoji: v }))))} />
                </span>
              )}
              {cover.url ? null : (
                <Button variant="ghost" size="sm" className="text-ink-3! hover:text-ink!" onClick={() => changeCover({ coverUrl: randomGalleryCover() })}>
                  {t("addCover")}
                </Button>
              )}
              {/* The top bar's Comments button is the same action while it shows. */}
              {opts.showComments ? null : (
                <Button variant="ghost" size="sm" className="text-ink-3! hover:text-ink!" onClick={addComment}>
                  {t("addComment")}
                </Button>
              )}
            </>
          )}
          </div>
          {bar ? (
            <span className="ml-auto flex shrink-0 items-center gap-1 pointer-coarse:[&>[data-variant]]:h-11">
              {lockedButton}
              <PageModeToggle />
              {canEdit ? <PageStats pageId={page.id} className={gapMeta} /> : null}
            </span>
          ) : null}
          </div>
          {/* Icon and title: below the cover, or dragged onto it (by the grip or the icon) like a hero banner. */}
          <CoverHero slot={coverSlot} cover={cover.url} pos={opts.heroPos} editable={!locked} onChange={(p) => setOption("heroPos", p)} onCoverClassName="w-[min(720px,calc(100%-32px))]">
            <div className="flex w-full items-start gap-3">
            {icon ? (
              <div data-hero-drag className="flex h-[1lh] w-fit shrink-0 items-center text-page-title">
                <IconPicker value={icon} disabled={locked} onChange={(v) => (setIcon(v), start(async () => void (await updatePageMeta(page.id, { iconEmoji: v }))))} />
              </div>
            ) : null}
            <textarea
              ref={titleRef}
              rows={1}
              value={titleLock?.raw ?? title}
              maxLength={500}
              readOnly={locked || Boolean(titleLock)}
              onChange={(e) => (at.change(e.target.value), saveTitle(e.target.value))}
              onBlur={at.close}
              {...at.aria}
              onKeyDown={(e) => {
                if (at.key(e)) return e.preventDefault();
                if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") {
                  // First press: the title's text (native). Second: every block of the page, the title copied with them.
                  const t = e.currentTarget;
                  if (titleStep({ value: t.value, start: t.selectionStart, end: t.selectionEnd }) === "text") return;
                  e.preventDefault();
                  t.blur();
                  window.dispatchEvent(new CustomEvent(SELECT_ALL_BLOCKS_EVENT, { detail: { title: t.value } }));
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  document.querySelector<HTMLElement>("[data-page-body] .bn-editor")?.focus();
                }
              }}
              placeholder={t("untitled")}
              autoFocus={!page.title && !locked && !titleLock}
              aria-label="Page title"
              style={{ fontFamily: "var(--font-headings, var(--font-editor, var(--font-global)))" }}
              className="min-w-0 flex-1 resize-none overflow-hidden bg-transparent text-page-title font-bold text-ink outline-none max-sm:-my-1.5 max-sm:min-h-11 max-sm:py-1.5 placeholder:text-ink-4"
            />
            {at.menu}
            <ReckonBadge pageId={page.id} />
            {titleAdornment ? <div className="flex h-[1lh] shrink-0 items-center text-page-title"><span className="text-base">{titleAdornment}</span></div> : null}
            </div>
          </CoverHero>
          {titleLock ? <p className="text-sm text-ink-3">{t("titleFrom", { from: titleLock.from, raw: titleLock.raw ? "yes" : "no" })}</p> : null}
          {opts.showBacklinks ? <Backlinks links={backlinks} /> : null}
        </header>
        {properties && opts.showProperties ? <div inert={!editing || undefined}>{properties}</div> : null}
        <div
          data-page-body
          inert={opts.locked || undefined}
          className={cx(
            (opts.locked || !editing) && "[&_.bn-side-menu]:hidden [&_.bn-formatting-toolbar]:hidden",
            !opts.showInlineComments && "[&_.bn-thread-mark]:!bg-transparent [&_.bn-thread-mark]:!border-transparent",
          )}
        >
          <Editor pageId={page.id} userName={userName} readOnly={locked} level={level} />
        </div>
      </article>
      <UndoStatus status={status} toast />
    </div>
  );
}

/** Every page opens in Edit; View (Present) is one E away. */
export function PageView(props: Parameters<typeof PageViewInner>[0]) {
  return (
    <PageModeProvider canEdit={atLeast(props.level ?? "edit", "edit")}>
      <PageViewInner {...props} />
    </PageModeProvider>
  );
}

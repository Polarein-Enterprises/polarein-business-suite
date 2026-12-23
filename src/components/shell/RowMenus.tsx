"use client";

/*
 * The items of the sidebar's row menus, written once for both the "⋯" dropdown and the right-click context menu
 * (Radix DropdownMenu and ContextMenu share Item/Separator/Label, so `P` is whichever the caller renders in).
 * Notion's set: pages get favourite, copy link, duplicate, rename, change icon, move, open in new tab, trash and
 * a "Last edited" footer; teamspaces get rename, icon, settings, link, members, leave and archive.
 */
import type { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { say } from "@/lib/say";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { restorePage, setFavorite, setTeamspaceShowProgress, trashPage } from "@/server/actions";
import { pageLastEdited } from "@/server/sidebar-actions";
import { useFormatWhen } from "@/components/page-tools/HistoryPanel";
import { itemClass } from "@/components/database/AddMenu";
import { IconArchive, IconArrowUpRight, IconCheck, IconCopy, IconLink, IconLogOut, IconPage, IconPencil, IconSliders, IconStar, IconTrash, IconUserPlus } from "@/components/ui/icons";
import { useCopy } from "@/lib/use-copy";

/** Either menu's primitives. */
export type Prim = typeof DM;

const Hint = ({ children }: { children: ReactNode }) => <span className="ml-auto pl-4 text-xs text-ink-3">{children}</span>;

/** Copy link: a path on this server. */
function useCopyLink() {
  const copy = useCopy();
  return (path: string, done: string, failed: string) => void copy(new URL(path, location.origin).href).then((ok) => say(ok ? done : failed));
}

/** "Last edited by X · time", fetched when the menu opens (the sidebar doesn't carry it for every page). */
function LastEdited({ pageId }: { pageId: string }) {
  const [info, setInfo] = useState<{ name: string | null; at: string } | null | undefined>();
  useEffect(() => void pageLastEdited(pageId).then(setInfo), [pageId]);
  const t = useTranslations("shell.rowMenu");
  const formatWhen = useFormatWhen();
  if (!info) return null;
  return <p className="px-2.5 pt-1.5 pb-1 text-xs text-ink-3">{t("lastEdited", { name: info.name ?? t("someone"), when: formatWhen(info.at) })}</p>;
}

export type PageMenuNode = { id: string; title: string; canEdit?: boolean };

export function PageMenuItems({ P, node, fav, onRename, onIcon, onMove }: { P: Prim; node: PageMenuNode; fav: boolean; onRename: () => void; onIcon: () => void; onMove: () => void }) {
  const copyLink = useCopyLink();
  const router = useRouter();
  const t = useTranslations("shell.rowMenu");
  const [, start] = useTransition();
  const canEdit = node.canEdit !== false;
  return (
    <>
      <P.Item className={itemClass} onSelect={() => start(async () => void (await setFavorite(node.id, !fav)))}>
        <IconStar size={15} /> {fav ? t("removeFavorite") : t("addFavorite")}
      </P.Item>
      <P.Item className={itemClass} onSelect={() => copyLink(`/p/${node.id}`, t("linkCopied"), t("copyFailed"))}>
        <IconLink size={15} /> {t("copyLink")}
      </P.Item>
      <P.Item className={itemClass} onSelect={() => router.push(`/p/${node.id}/copy`)}>
        <IconCopy size={15} /> {t("duplicate")}
      </P.Item>
      {canEdit ? (
        <>
          <P.Item className={itemClass} onSelect={onRename}>
            <IconPencil size={15} /> {t("rename")} <Hint>F2</Hint>
          </P.Item>
          <P.Item className={itemClass} onSelect={onIcon}>
            <IconPage size={15} /> {t("changeIcon")}
          </P.Item>
          <P.Item className={itemClass} onSelect={onMove}>
            <IconArrowUpRight size={15} /> {t("moveTo")}
          </P.Item>
        </>
      ) : null}
      <P.Item className={itemClass} onSelect={() => window.open(`/p/${node.id}`, "_blank", "noopener")}>
        <IconArrowUpRight size={15} /> {t("openNewTab")}
      </P.Item>
      {canEdit ? (
        <>
          <P.Separator className="my-1 h-px bg-line" />
          <P.Item
            className={itemClass}
            onSelect={() =>
              start(async () => {
                const r = await trashPage(node.id);
                if (!r.ok) return alert(r.error);
                if (location.pathname === `/p/${node.id}`) router.push("/");
                const title = node.title || t("untitled");
                say(t("moved", { title }), () => void restorePage(node.id).then((u) => say(u.ok ? t("restored", { title }) : u.error)));
              })
            }
          >
            <IconTrash size={15} /> {t("moveToTrash")}
          </P.Item>
        </>
      ) : null}
      <P.Separator className="my-1 h-px bg-line" />
      <LastEdited pageId={node.id} />
    </>
  );
}

export type TeamspaceMenuInfo = { id: string; name: string; canManageSettings: boolean; canManagePeople: boolean };

/** `showProgress` adds the "Progress bar" toggle (it lived in the "+" menu until "+" became the new-item chooser). */
export function TeamspaceMenuItems({ P, ts, isAdmin, href, showProgress, onRename, onIcon, onLeave, onArchive }: { P: Prim; ts: TeamspaceMenuInfo; isAdmin: boolean; href?: string; showProgress?: boolean; onRename: () => void; onIcon: () => void; onLeave: () => void; onArchive: () => void }) {
  const copyLink = useCopyLink();
  const router = useRouter();
  const t = useTranslations("shell.rowMenu");
  return (
    <>
      {href ? (
        <P.Item className={itemClass} onSelect={() => router.push(href)}>
          <IconArrowUpRight size={15} /> {t("openTeamspace")}
        </P.Item>
      ) : null}
      {ts.canManageSettings ? (
        <>
          <P.Item className={itemClass} onSelect={onRename}>
            <IconPencil size={15} /> {t("rename")} <Hint>F2</Hint>
          </P.Item>
          <P.Item className={itemClass} onSelect={onIcon}>
            <IconPage size={15} /> {t("changeIcon")}
          </P.Item>
          <P.Item className={itemClass} onSelect={() => router.push(`/t/${ts.id}`)}>
            <IconSliders size={15} /> {t("teamspaceSettings")}
          </P.Item>
        </>
      ) : null}
      <P.Item className={itemClass} onSelect={() => copyLink(`/t/${ts.id}`, t("linkCopied"), t("copyFailed"))}>
        <IconLink size={15} /> {t("copyLink")}
      </P.Item>
      {ts.canManagePeople ? (
        <P.Item className={itemClass} onSelect={() => router.push(`/t/${ts.id}?add=members`)}>
          <IconUserPlus size={15} /> {t("addMembers")}
        </P.Item>
      ) : null}
      {showProgress !== undefined ? (
        <P.CheckboxItem className={itemClass} checked={showProgress} onCheckedChange={(on) => void setTeamspaceShowProgress(ts.id, on === true)}>
          <span className="grid w-[15px] place-items-center">
            <P.ItemIndicator>
              <IconCheck size={14} />
            </P.ItemIndicator>
          </span>
          {t("progressBar")}
        </P.CheckboxItem>
      ) : null}
      <P.Separator className="my-1 h-px bg-line" />
      <P.Item className={itemClass} onSelect={onLeave}>
        <IconLogOut size={15} /> {t("leave")}
      </P.Item>
      {isAdmin ? (
        <P.Item className={itemClass} onSelect={onArchive}>
          <IconArchive size={15} /> {t("archive")}
        </P.Item>
      ) : null}
    </>
  );
}

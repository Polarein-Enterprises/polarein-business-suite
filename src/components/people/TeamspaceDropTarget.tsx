"use client";

/*
 * Wraps any element so it takes drops for a teamspace (or My pages, teamspaceId null):
 * people dragged from a MemberList join it, a page dragged from a page row or a page link moves to its top level.
 * Other drags pass it by (the shared DndProvider only offers a target the kinds it accepts).
 */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { addTeamspaceMembers, movePage } from "@/server/actions";
import { cx } from "@/components/ui/cx";
import { useDropTarget, type DragKind } from "@/components/dnd/DndProvider";
import { addedMessage } from "@/lib/people-selection";

/** Adds people to a teamspace and keeps a short status line ("Added 3 people to Vareeka") for a few seconds. */
export function useAddPeople() {
  const t = useTranslations("workspaceTools.people");
  const [status, setStatus] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 4000);
    return () => clearTimeout(timer);
  }, [status]);
  const add = (teamspaceId: string, name: string, userIds: string[]) =>
    start(async () => {
      if (!userIds.length) return setStatus(t("inactiveNotAdded"));
      const r = await addTeamspaceMembers(teamspaceId, userIds);
      setStatus(r.ok ? addedMessage(r.data, userIds.length, name) : r.error);
    });
  return { status, pending, add, setStatus, start };
}

/**
 * `pages={false}` takes people only. With `teamspaceId` null it takes pages only (My pages).
 * `tree` marks a page tree's own header: rows of that tree place their drop themselves.
 */
export function TeamspaceDropTarget({
  teamspaceId,
  name,
  pages = true,
  tree,
  className,
  children,
}: {
  teamspaceId: string | null;
  name: string;
  pages?: boolean;
  tree?: string;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslations("workspaceTools.people");
  const { status, add, setStatus, start } = useAddPeople();
  const accepts: DragKind[] = [...(teamspaceId ? (["people"] as const) : []), ...(pages ? (["page"] as const) : [])];
  const { setNodeRef, isOver } = useDropTarget({
    accepts,
    label: name,
    tree,
    disabled: !accepts.length,
    onDrop: (d) => {
      if (d.kind === "people") return add(teamspaceId!, name, d.ids?.() ?? []);
      const page = d.page;
      if (!page) return;
      start(async () => {
        const r = await movePage({ pageId: page.id, parentId: null, teamspaceId });
        setStatus(r.ok ? t("moved", { title: page.title || t("untitled"), name }) : r.error);
      });
    },
  });
  if (!accepts.length) return children;
  return (
    <div ref={setNodeRef} data-over={isOver || undefined} className={cx("drop-target rounded-xs", className)}>
      {children}
      <p role="status" aria-live="polite" className={cx("text-sm text-ink-2", status && "px-2.5 py-1")}>
        {status}
      </p>
    </div>
  );
}

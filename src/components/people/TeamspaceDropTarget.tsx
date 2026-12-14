"use client";

/*
 * Wraps any element so it takes drops for a teamspace (or My pages, teamspaceId null):
 * people dragged from a MemberList join it, a page dragged from a page row moves to its top level.
 * Only reacts to drags carrying those MIME types (src/lib/dnd.ts), so other drags pass through.
 */
import { useEffect, useState, useTransition, type DragEvent, type ReactNode } from "react";
import { addTeamspaceMembers, movePage } from "@/server/actions";
import { cx } from "@/components/ui/cx";
import { PAGE_MIME, PEOPLE_MIME, carries, isIdList, isPageRef, readDrag } from "@/lib/dnd";
import { addedMessage } from "@/lib/people-selection";

/** Adds people to a teamspace and keeps a short status line ("Added 3 people to Vareeka") for a few seconds. */
export function useAddPeople() {
  const [status, setStatus] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(""), 4000);
    return () => clearTimeout(t);
  }, [status]);
  const add = (teamspaceId: string, name: string, userIds: string[]) =>
    start(async () => {
      if (!userIds.length) return setStatus("Inactive people can't be added");
      const r = await addTeamspaceMembers(teamspaceId, userIds);
      setStatus(r.ok ? addedMessage(r.data, userIds.length, name) : r.error);
    });
  return { status, pending, add, setStatus, start };
}

/** `pages={false}` takes people only. With `teamspaceId` null it takes pages only (My pages). */
export function TeamspaceDropTarget({
  teamspaceId,
  name,
  pages = true,
  className,
  children,
}: {
  teamspaceId: string | null;
  name: string;
  pages?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const { status, add, setStatus, start } = useAddPeople();
  if (!teamspaceId && !pages) return children;
  const kind = (e: DragEvent) => (teamspaceId && carries(e.dataTransfer, PEOPLE_MIME) ? "people" : pages && carries(e.dataTransfer, PAGE_MIME) ? "page" : null);
  return (
    <div
      onDragOver={(e) => {
        const k = kind(e);
        if (!k) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = k === "people" ? "copy" : "move";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        const k = kind(e);
        if (!k) return;
        e.preventDefault();
        setOver(false);
        if (k === "people") return add(teamspaceId!, name, readDrag(e.dataTransfer, PEOPLE_MIME, isIdList) ?? []);
        const page = readDrag(e.dataTransfer, PAGE_MIME, isPageRef);
        if (!page) return;
        start(async () => {
          const r = await movePage({ pageId: page.id, parentId: null, teamspaceId });
          setStatus(r.ok ? `Moved ${page.title || "Untitled"} to ${name}` : r.error);
        });
      }}
      className={cx("rounded-xs", over && "outline outline-1 -outline-offset-1 outline-ink", className)}
    >
      {children}
      <p role="status" aria-live="polite" className={cx("text-sm text-ink-2", status && "px-2.5 py-1")}>
        {status}
      </p>
    </div>
  );
}

"use client";

/*
 * Wraps any element so people dragged from a MemberList can be dropped on it to join a teamspace.
 * Only reacts to drags carrying PEOPLE_MIME, so page drag-and-drop inside or around it keeps working.
 */
import { useEffect, useState, useTransition, type DragEvent, type ReactNode } from "react";
import { addTeamspaceMembers } from "@/server/actions";
import { cx } from "@/components/ui/cx";
import { addedMessage } from "@/lib/people-selection";

/** Drag payload type: JSON array of user ids. */
export const PEOPLE_MIME = "application/x-pbs-people";
export const hasPeople = (e: DragEvent) => e.dataTransfer.types.includes(PEOPLE_MIME);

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
  return { status, pending, add };
}

/** `teamspaceId` null renders the children untouched (e.g. My pages). */
export function TeamspaceDropTarget({ teamspaceId, name, className, children }: { teamspaceId: string | null; name: string; className?: string; children: ReactNode }) {
  const [over, setOver] = useState(false);
  const { status, add } = useAddPeople();
  if (!teamspaceId) return children;
  return (
    <div
      onDragOver={(e) => {
        if (!hasPeople(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasPeople(e)) return;
        e.preventDefault();
        setOver(false);
        let ids: string[] = [];
        try {
          ids = JSON.parse(e.dataTransfer.getData(PEOPLE_MIME));
        } catch {}
        add(teamspaceId, name, ids);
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

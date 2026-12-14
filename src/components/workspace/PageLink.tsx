"use client";

/* A link to a page that can also be dragged (onto a teamspace to move it, or onto Trash). */
import Link from "next/link";
import type { ComponentProps } from "react";
import { PAGE_MIME } from "@/lib/dnd";

export function PageLink({ id, title, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { id: string; title: string }) {
  return (
    <Link
      {...props}
      href={`/p/${id}`}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(PAGE_MIME, JSON.stringify({ id, title }));
      }}
    />
  );
}

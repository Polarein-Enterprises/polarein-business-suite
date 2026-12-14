"use client";

/* Sidebar "People" row: links to /people, and its chevron shows the org's people as name rows, to drag onto any sidebar teamspace header. Remembers if it's collapsed. */
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconChevronDown, IconChevronRight, IconUsers } from "@/components/ui/icons";
import { MemberList, type MemberListPerson, type MemberListTeamspace } from "./MemberList";

const KEY = "pbs.sidebar.people";

export function SidebarPeople({ people, teamspaces }: { people: MemberListPerson[]; teamspaces: MemberListTeamspace[] }) {
  const [open, setOpen] = useState(true);
  const active = usePathname() === "/people";
  useEffect(() => setOpen(localStorage.getItem(KEY) !== "closed"), []);
  return (
    <div className="flex flex-col">
      <div className={`flex h-7 items-center rounded-sm text-base text-ink-2 transition-colors hover:bg-hover ${active ? "bg-active" : ""}`}>
        <Link href="/people" aria-current={active ? "page" : undefined} className={`flex h-full flex-1 items-center gap-3 rounded-sm px-2.5 hover:text-ink ${active ? "font-medium text-ink" : ""}`}>
          <IconUsers size={18} />
          People
        </Link>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Hide people list" : "Show people list"}
          onClick={() => {
            localStorage.setItem(KEY, open ? "closed" : "open");
            setOpen(!open);
          }}
          className="grid size-7 place-items-center rounded-sm text-ink-4 hover:bg-hover hover:text-ink"
        >
          {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </button>
      </div>
      {open ? <MemberList compact people={people} teamspaces={teamspaces} label="People" /> : null}
    </div>
  );
}

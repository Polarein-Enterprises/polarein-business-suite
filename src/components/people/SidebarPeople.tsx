"use client";

/* Sidebar "People" group: the org's people as name rows, to drag onto any sidebar teamspace header. Remembers if it's collapsed. */
import { useEffect, useState } from "react";
import { IconChevronDown, IconChevronRight } from "@/components/ui/icons";
import { MemberList, type MemberListPerson, type MemberListTeamspace } from "./MemberList";

const KEY = "pbs.sidebar.people";

export function SidebarPeople({ people, teamspaces }: { people: MemberListPerson[]; teamspaces: MemberListTeamspace[] }) {
  const [open, setOpen] = useState(true);
  useEffect(() => setOpen(localStorage.getItem(KEY) !== "closed"), []);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          localStorage.setItem(KEY, open ? "closed" : "open");
          setOpen(!open);
        }}
        className="flex h-8 items-center gap-2 px-2.5 text-sm text-ink-3 hover:text-ink"
      >
        <span className="flex-1 text-left">People</span>
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
      </button>
      {open ? <MemberList compact people={people} teamspaces={teamspaces} label="People" /> : null}
    </div>
  );
}

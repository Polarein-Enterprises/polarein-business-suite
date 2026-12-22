"use client";

/* Sidebar "People" row: links to /people, and its chevron shows the org's people as name rows, to drag onto any sidebar teamspace header. Remembers if it's collapsed. */
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconChevronRight, IconUsers } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { SidebarPill } from "@/components/shell/PageTree";
import { MemberList, type MemberListPerson, type MemberListTeamspace } from "./MemberList";

const KEY = "pbs.sidebar.people";

export function SidebarPeople({ people, teamspaces }: { people: MemberListPerson[]; teamspaces: MemberListTeamspace[] }) {
  const t = useTranslations("workspaceTools.people");
  const [open, setOpen] = useState(true);
  const active = usePathname() === "/people";
  useEffect(() => setOpen(localStorage.getItem(KEY) !== "closed"), []);
  return (
    <div className="sb-people flex flex-col">
      {/* On the sidebar grid: the list toggle in the chevron gutter, the icon box, the label. */}
      <div data-active={active || undefined} className="sb-row group hover:bg-hover">
        {active ? <SidebarPill /> : null}
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? t("hideList") : t("showList")}
          onClick={() => {
            localStorage.setItem(KEY, open ? "closed" : "open");
            setOpen(!open);
          }}
          className="sb-chev"
        >
          <IconChevronRight size={14} className={cx("transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")} />
        </button>
        <Link href="/people" aria-current={active ? "page" : undefined} className="sb-link">
          <span className="sb-ico">
            <IconUsers size={18} />
          </span>
          <span className="sb-label">{t("label")}</span>
        </Link>
      </div>
      {open ? <MemberList compact people={people} teamspaces={teamspaces} label={t("label")} /> : null}
    </div>
  );
}

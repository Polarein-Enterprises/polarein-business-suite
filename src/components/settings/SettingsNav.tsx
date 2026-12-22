"use client";

/*
 * Settings' shell (docs/org-settings-spec.md §2.1): a 220 px left nav (Account / Organisation / Developer) beside
 * the page, max 720 px. Phones (< 768 px): /settings is the nav; a page hides it and shows "← Settings".
 * Esc or ← leaves Settings for the page you came from (SettingsShortcut records it). Old #anchors redirect.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createContext, useEffect, useRef, useState } from "react";
import { accountSections, HASH_REDIRECTS, ORG_SECTIONS, canSeeOrgSection, searchSettings, settingsTitle } from "@/lib/settings-nav";
import { canManageOrg, type OrgRole } from "@/lib/org";
import { OrgMark } from "@/components/shell/WorkspaceMenu";
import { IconChevronLeft, IconLock } from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/Tooltip";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { SETTINGS_FROM } from "./SettingsShortcut";
import { Avatar } from "@/components/ui/Avatar";

const row =
  "flex h-8 min-w-0 items-center rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-[current=page]:bg-active aria-[current=page]:font-medium aria-[current=page]:text-ink max-[767px]:h-11 max-[767px]:border-b max-[767px]:border-line max-[767px]:rounded-none";
const label = "flex h-8 min-w-0 items-center gap-2 px-2 text-xs font-medium text-ink-3";

/** 7.8 GP-12: the organisation's support contact, for the settings error screen (error.tsx). "" when unset. */
export const SupportContact = createContext("");

/** 7.8 GP-10: pages a Member can open where only owners and admins can change things. */
const LOCKED_FOR_MEMBERS = ["general", "company"];

type Props = {
  support?: string;
  me: { name: string; email: string; avatarUrl?: string };
  org: { name: string; logoUrl?: string; icon?: string };
  role: OrgRole;
  developer: boolean;
  /** Pages a Member's custom role opens beyond their built-in list (7.6 AC-20). */
  extraOrg?: string[];
  children: React.ReactNode;
};

/** Leave Settings: back to the page you opened it from, else Home. */
function useLeave() {
  const router = useRouter();
  return () => router.push(sessionStorage.getItem(SETTINGS_FROM) ?? "/");
}

export function SettingsShell({ me, org, role, developer, extraOrg = [], support = "", children }: Props) {
  const t = useTranslations("shell.settings");
  const search = useRef<HTMLInputElement>(null);
  const path = usePathname();
  const router = useRouter();
  const leave = useLeave();
  const [query, setQuery] = useState("");
  const root = path === "/settings";
  const current = (href: string) => (path === href || (root && href === "/settings/account") ? "page" : undefined);

  useEffect(() => {
    const to = HASH_REDIRECTS[location.hash.slice(1)];
    if (to) router.replace(to);
  }, [router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      // Esc in a field, menu or dialog is theirs.
      if (t?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [role=listbox]")) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      leave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // 7.8 GP-10: "/" jumps to the search box, unless it is being typed somewhere or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [role=listbox]")) return;
      if (document.querySelector("[role=dialog], [role=alertdialog]") || !search.current?.offsetParent) return;
      e.preventDefault();
      search.current.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const orgItems = ORG_SECTIONS.filter(([slug]) => canSeeOrgSection(role, slug) || extraOrg.includes(slug));
  const q = query.trim().toLowerCase();
  const hits = q ? searchSettings(q, role) : [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-2">
        {/* Phones inside a page: back to the nav. Elsewhere: leave Settings. */}
        <Link
          href="/settings"
          className={cx("-ml-2 hidden h-11 items-center gap-1 rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink", !root && "max-[767px]:flex")}
        >
          <IconChevronLeft size={16} /> Settings
        </Link>
        <button
          type="button"
          onClick={leave}
          aria-label="Close settings"
          title="Close settings (Esc)"
          className={cx(
            "-ml-2 flex size-8 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) max-[767px]:size-11",
            !root && "max-[767px]:hidden",
          )}
        >
          <IconChevronLeft size={16} />
        </button>
        <h1 className="text-title font-semibold">
          {root ? (
            <>
              <span className="max-[767px]:hidden">{settingsTitle(path)}</span>
              <span className="hidden max-[767px]:inline">Settings</span>
            </>
          ) : (
            settingsTitle(path)
          )}
        </h1>
      </div>
      <div className="grid gap-8 min-[768px]:grid-cols-[220px_minmax(0,720px)]">
        <nav
          aria-label="Settings"
          className={cx("flex flex-col gap-px min-[768px]:sticky min-[768px]:top-10 min-[768px]:self-start", !root && "max-[767px]:hidden")}
        >
          {/* Plain identity card: the Account link below already goes to /settings/account. */}
          <div className="mb-3 flex min-w-0 items-center gap-2 px-2 py-1.5">
            <Avatar name={me.name} url={me.avatarUrl} size="md" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium text-ink">{me.name}</span>
              <span className="truncate text-xs text-ink-3">{me.email}</span>
            </span>
          </div>
          <Input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && query && (e.preventDefault(), setQuery(""))}
            placeholder="Search settings"
            aria-label="Search settings"
            className="mb-3 h-8 text-sm max-[767px]:h-11"
          />
          {q ? (
            <div role="region" aria-live="polite" aria-label="Search results" className="flex flex-col gap-px">
              {hits.length ? (
                hits.map((h) => (
                  <Link key={h.href + h.title} href={h.href} onClick={() => setQuery("")} className={cx(row, "h-auto min-h-8 flex-col items-start py-1")}>
                    <span className="truncate">{h.title}</span>
                    <span className="truncate text-xs text-ink-3">{h.where}</span>
                  </Link>
                ))
              ) : (
                <p className="px-2 text-sm text-ink-3">No settings match “{query.trim()}”.</p>
              )}
            </div>
          ) : null}
          <div className={cx("flex flex-col gap-px", q && "hidden")}>
            <span className={label}>Account</span>
            {accountSections(role).map(([slug, text]) => (
              <Link key={slug} href={`/settings/${slug}`} aria-current={current(`/settings/${slug}`)} className={row}>
                {text}
              </Link>
            ))}
            {orgItems.length ? (
              <>
                <span className={cx(label, "mt-4")}>
                  <OrgMark name={org.name} logoUrl={org.logoUrl} icon={org.icon} size={16} />
                  <span className="truncate">{org.name}</span>
                </span>
                {orgItems.map(([slug, text]) => {
                  const href = `/settings/organisation/${slug}`;
                  return (
                    <Link key={slug} href={href} aria-current={current(href)} className={row}>
                      {text}
                      {!canManageOrg(role) && LOCKED_FOR_MEMBERS.includes(slug) ? (
                        <Tooltip content={t("locked")} side="right">
                          <span role="img" aria-label={t("locked")} className="ml-auto pl-2 text-ink-4">
                            <IconLock size={14} />
                          </span>
                        </Tooltip>
                      ) : null}
                    </Link>
                  );
                })}
              </>
            ) : null}
            {developer ? (
              <>
                <span className={cx(label, "mt-4")}>Developer</span>
                <Link href="/settings/view-as" aria-current={current("/settings/view-as")} className={row}>
                  View as
                </Link>
              </>
            ) : null}
          </div>
        </nav>
        <div className={cx("flex min-w-0 flex-col gap-6", root && "max-[767px]:hidden")}>
          <SupportContact.Provider value={support}>{children}</SupportContact.Provider>
        </div>
      </div>
    </div>
  );
}

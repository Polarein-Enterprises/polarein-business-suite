"use client";

/*
 * Settings' shell (docs/org-settings-spec.md §2.1): a 220 px left nav (Account / Organisation / Developer) beside
 * the page, max 720 px. Phones (< 768 px): /settings is the nav; a page hides it and shows "← Settings".
 * Esc or ← leaves Settings for the page you came from (SettingsShortcut records it). Old #anchors redirect.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { ACCOUNT_SECTIONS, HASH_REDIRECTS, ORG_SECTIONS, canSeeOrgSection, settingsTitle } from "@/lib/settings-nav";
import type { OrgRole } from "@/lib/org";
import { OrgMark } from "@/components/shell/WorkspaceMenu";
import { IconChevronLeft } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { SETTINGS_FROM } from "./SettingsShortcut";

const row =
  "flex h-8 min-w-0 items-center rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-[current=page]:bg-active aria-[current=page]:font-medium aria-[current=page]:text-ink max-[767px]:h-11 max-[767px]:border-b max-[767px]:border-line max-[767px]:rounded-none";
const label = "flex h-8 min-w-0 items-center gap-2 px-2 text-xs font-medium text-ink-3";

type Props = {
  me: { name: string; email: string };
  org: { name: string; logoUrl?: string; icon?: string };
  role: OrgRole;
  developer: boolean;
  children: React.ReactNode;
};

/** Leave Settings: back to the page you opened it from, else Home. */
function useLeave() {
  const router = useRouter();
  return () => router.push(sessionStorage.getItem(SETTINGS_FROM) ?? "/");
}

export function SettingsShell({ me, org, role, developer, children }: Props) {
  const path = usePathname();
  const router = useRouter();
  const leave = useLeave();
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

  const orgItems = ORG_SECTIONS.filter(([slug]) => canSeeOrgSection(role, slug));
  const initials = me.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-2">
        {/* Phones inside a page: back to the nav. Elsewhere: leave Settings. */}
        <Link href="/settings" className={cx("-ml-2 hidden h-11 items-center gap-1 rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink", !root && "max-[767px]:flex")}>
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
        <nav aria-label="Settings" className={cx("flex flex-col gap-px min-[768px]:sticky min-[768px]:top-10 min-[768px]:self-start", !root && "max-[767px]:hidden")}>
          <Link href="/settings/account" className="mb-3 flex min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
            <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent uppercase">
              {initials}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium text-ink">{me.name}</span>
              <span className="truncate text-xs text-ink-3">{me.email}</span>
            </span>
          </Link>
          <span className={label}>Account</span>
          {ACCOUNT_SECTIONS.map(([slug, text]) => (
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
        </nav>
        <div className={cx("flex min-w-0 flex-col gap-6", root && "max-[767px]:hidden")}>{children}</div>
      </div>
    </div>
  );
}

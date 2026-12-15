"use client";

/* Settings ▸ Organisation's left nav: Account (the main Settings page's sections) and Organisation (its own routes). */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/components/ui/cx";

export const ORG_SECTIONS = [
  ["general", "General"],
  ["teamspaces", "Teamspaces"],
  ["members", "Members"],
  ["teams", "Teams"],
  ["billing", "Billing details"],
] as const;

const row =
  "flex h-8 min-w-0 items-center rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-[current=page]:bg-active aria-[current=page]:font-medium aria-[current=page]:text-ink";
const label = "flex h-8 items-center px-2 text-xs font-medium text-ink-3";

export function SettingsNav() {
  const path = usePathname();
  return (
    <nav aria-label="Settings" className="flex flex-col gap-px min-[900px]:sticky min-[900px]:top-10 min-[900px]:self-start">
      <span className={label}>Account</span>
      <Link href="/settings#profile" className={row}>
        Profile
      </Link>
      <Link href="/settings#appearance" className={row}>
        Preferences
      </Link>
      <span className={cx(label, "mt-4")}>Organisation</span>
      {ORG_SECTIONS.map(([slug, text]) => {
        const href = `/settings/organisation/${slug}`;
        return (
          <Link key={slug} href={href} aria-current={path === href ? "page" : undefined} className={row}>
            {text}
          </Link>
        );
      })}
    </nav>
  );
}

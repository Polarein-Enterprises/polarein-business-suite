"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ClientNav } from "@/server/client-shell";
import { cx } from "@/components/ui/cx";

const row = (active: boolean) =>
  cx("press flex min-h-9 items-center gap-2 rounded-sm px-2 text-base text-ink transition-colors hover:bg-hover max-sm:min-h-11", active && "bg-active");

/** 7.6 AC-14: a client's whole sidebar: Home, then the pages and table views shared with them. */
export function ClientNavList({ nav }: { nav: ClientNav }) {
  const pathname = usePathname();
  const t = useTranslations("shell.clientNav");
  return (
    <nav aria-label={t("shared")} className="-mx-(--sb-x) hidden min-h-0 flex-1 flex-col gap-px overflow-y-auto px-(--sb-x) sb-full:flex">
      <Link href="/" className={row(pathname === "/")} aria-current={pathname === "/" ? "page" : undefined}>
        <span aria-hidden>🏠</span>
        <span className="truncate">{t("home")}</span>
      </Link>
      {nav.pages.length ? <p className="px-2 pt-3 pb-1 text-xs font-medium text-ink-3">{t("shared")}</p> : null}
      {nav.pages.map((p) => (
        <Link key={p.id} href={`/p/${p.id}`} className={row(pathname === `/p/${p.id}`)} aria-current={pathname === `/p/${p.id}` ? "page" : undefined}>
          <span aria-hidden>{p.iconEmoji ?? "📄"}</span>
          <span className="truncate">{p.title}</span>
        </Link>
      ))}
      {nav.views.length ? <p className="px-2 pt-3 pb-1 text-xs font-medium text-ink-3">{t("tables")}</p> : null}
      {nav.views.map((v) => (
        <Link key={v.id} href={`/cv/${v.id}`} className={row(pathname === `/cv/${v.id}`)} aria-current={pathname === `/cv/${v.id}` ? "page" : undefined}>
          <span aria-hidden>▦</span>
          <span className="truncate">{v.label.replace(/ · Table$/, "")}</span>
        </Link>
      ))}
    </nav>
  );
}

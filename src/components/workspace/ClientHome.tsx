import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { formatDate } from "@/lib/format";
import { getUserLocale } from "@/i18n/request";
import type { ClientNav } from "@/server/client-shell";

/** 7.6 AC-14: a client's home: the organisation's name and a plain list of what is shared with them, newest first. */
export async function ClientHome({ name, nav }: { name: string; nav: ClientNav }) {
  const t = await getTranslations("workspace.client");
  const loc = await getUserLocale();
  const when = (iso: string) => formatDate(iso, loc, new Intl.DateTimeFormat().resolvedOptions());
  const empty = !nav.pages.length && !nav.views.length;
  const row = "press flex min-h-14 items-center gap-3 rounded-sm px-3 py-2 transition-colors hover:bg-hover max-sm:min-h-14";
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6">
      <h1 className="text-3xl font-semibold text-ink">{name}</h1>
      {empty ? <p className="text-base text-ink-3">{t("nothing")}</p> : null}
      {nav.pages.length ? (
        <section aria-label={t("shared")} className="flex flex-col">
          {nav.pages.map((p) => (
            <Link key={p.id} href={`/p/${p.id}`} className={row}>
              <span aria-hidden className="text-xl">{p.iconEmoji ?? "📄"}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-base text-ink">{p.title}</span>
                <span className="block truncate text-sm text-ink-3">{[p.sharedBy ? t("sharedBy", { name: p.sharedBy }) : null, when(p.sharedAt)].filter(Boolean).join(" · ")}</span>
              </span>
            </Link>
          ))}
        </section>
      ) : null}
      {nav.views.length ? (
        <section aria-label={t("tables")} className="flex flex-col">
          {nav.views.map((v) => (
            <Link key={v.id} href={`/cv/${v.id}`} className={row}>
              <span aria-hidden className="text-xl">▦</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-base text-ink">{v.label.replace(/ · Table$/, "")}</span>
                <span className="block truncate text-sm text-ink-3">{when(v.sharedAt)}</span>
              </span>
            </Link>
          ))}
        </section>
      ) : null}
    </div>
  );
}

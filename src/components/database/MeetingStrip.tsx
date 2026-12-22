import { useTranslations } from "next-intl";
import Link from "next/link";
import { IconMeetings } from "@/components/ui/icons";

export type StripRow = { id: string; title: string; meetingId: string; meetingTitle: string | null };

/** 7.3 phase D: today's rows made from meeting action items, pinned above the table. Separate from the view: no sort, filter or saved view changes. */
export function MeetingStrip({ rows }: { rows: StripRow[] }) {
  const t = useTranslations("database.meetingStrip");
  if (!rows.length) return null;
  return (
    <section aria-label={t("title")} className="flex flex-col gap-1 rounded-md bg-surface-sunken px-3 py-2">
      <h2 className="text-sm font-medium text-ink-2">
        {t("title")} <span className="num text-ink-3">{rows.length}</span>
      </h2>
      <ul className="flex max-h-40 flex-col overflow-y-auto">
        {rows.map((r) => (
          <li key={r.id} className="flex min-h-8 items-center gap-2 text-sm">
            <Link href={`/p/${r.id}`} className="min-w-0 flex-1 truncate rounded-xs text-ink hover:underline">{r.title || t("untitled")}</Link>
            <Link href={`/meetings/${r.meetingId}`} title={r.meetingTitle ?? t("open")} className="inline-flex h-5 max-w-[40%] shrink-0 items-center gap-1 truncate rounded-full bg-surface px-2 text-xs text-ink-3 hover:text-ink">
              <IconMeetings size={11} />
              {t("from")}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

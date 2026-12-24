"use client";

/*
 * 7.3 "Project or client": a page the person can open (searchPages: titles, access-checked as the sidebar). The link
 * grants nobody access to the page.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { IconClose, IconPage, IconProjects } from "@/components/ui/icons";
import type { SearchHit } from "@/lib/search";
import { searchPages } from "@/server/search";

export type PageRef = { id: string; title: string };

const rowClass = "flex min-h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none pointer-coarse:min-h-11";

/** `quiet`: with nothing picked the placeholder is only the button's name, not drawn (the filter chip already says "Project"). */
export function PagePicker({ value, onChange, placeholder, className, quiet }: { value: PageRef | null; onChange: (next: PageRef | null) => void; placeholder?: string; className?: string; quiet?: boolean }) {
  const t = useTranslations("meetings.pagePicker");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const timer = setTimeout(() => void searchPages(q).then((h) => live && setHits(h)), q ? 150 : 0);
    return () => ((live = false), clearTimeout(timer));
  }, [q, open]);
  const pick = (p: PageRef | null) => (onChange(p), setOpen(false), setQ(""));

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      className="w-80 p-1"
      trigger={
        <Button size="sm" variant={value ? "secondary" : "ghost"} icon={<IconProjects size={14} />} className={className}>
          <span className={quiet && !value ? "sr-only" : "max-w-48 truncate"}>{value ? value.title || t("untitled") : (placeholder ?? t("add"))}</span>
        </Button>
      }
    >
      <div className="p-1">
        <Input aria-label={t("search")} placeholder={t("searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      <ul aria-label={t("pages")} className="flex max-h-64 flex-col overflow-y-auto p-0.5">
        {value ? (
          <li>
            <button type="button" onClick={() => pick(null)} className={`${rowClass} text-ink-2`}>
              <IconClose size={14} className="text-ink-3" />
              {t("removeLink")}
            </button>
          </li>
        ) : null}
        {hits?.map((h) => (
          <li key={h.id}>
            <button type="button" onClick={() => pick({ id: h.id, title: h.title })} className={rowClass}>
              <span className="w-4 shrink-0 text-center">{h.iconEmoji ?? <IconPage size={14} className="inline text-ink-4" />}</span>
              <span className="min-w-0 flex-1 truncate">{h.title || t("untitled")}</span>
              {h.parent ? <span className="max-w-28 shrink-0 truncate text-xs text-ink-3">{h.parent}</span> : null}
            </button>
          </li>
        ))}
        {hits && !hits.length ? <li className="px-2 py-1.5 text-sm text-ink-3">{t("none")}</li> : null}
        {!hits ? <li className="px-2 py-1.5 text-sm text-ink-3">{t("searching")}</li> : null}
      </ul>
    </Popover>
  );
}

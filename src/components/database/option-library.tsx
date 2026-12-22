"use client";

/*
 * The workspace option library on the client: every Select, Multi-select and Status option made in this workspace
 * (src/server/workspace-options.ts), loaded when a picker or an option menu opens, and the "Created by" line.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { optionLibrary } from "@/server/database-actions";
import type { LibraryOption } from "@/server/workspace-options";
import type { PropOption } from "@/lib/props/types";
import { Avatar } from "@/components/ui/Avatar";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";

type Library = { options: LibraryOption[]; names: Record<string, string> };
const empty: Library = { options: [], names: {} };
let last: Library = empty;

/** The library, refetched each time `active` turns true (the last copy shows meanwhile). */
export function useLibrary(active: boolean): Library {
  const [lib, setLib] = useState(last);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void optionLibrary().then((r) => {
      if (!r.ok) return;
      last = r.data;
      if (live) setLib(r.data);
    });
    return () => {
      live = false;
    };
  }, [active]);
  return lib;
}

/** "Created by Aman · 17 Dec 2026", the same text the tooltips show. */
export function useCreatedText() {
  const t = useTranslations("database.optionLibrary");
  const locale = useUserLocale();
  return useCallback(
    (o: Pick<PropOption, "createdBy" | "createdAt">, names: Record<string, string>) => {
      const day = o.createdAt ? formatDate(o.createdAt, locale, { locale: "en-GB", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }) : "";
      return t("createdBy", { name: (o.createdBy && names[o.createdBy]) || t("unknown"), when: day ? ` · ${day}` : "" });
    },
    [t, locale],
  );
}

/** The small "Created by" line with the creator's avatar. */
export function CreatedBy({ option, names }: { option: Pick<PropOption, "createdBy" | "createdAt">; names: Record<string, string> }) {
  const who = (option.createdBy && names[option.createdBy]) || null;
  const createdText = useCreatedText();
  return (
    <p className="mb-2 flex items-center gap-1.5 px-1 text-xs text-ink-3">
      {who ? <Avatar seed={option.createdBy!} name={who} size="xs" /> : null}
      <span className="min-w-0 whitespace-nowrap">{createdText(option, names)}</span>
    </p>
  );
}

"use client";

/* 7.6 AC-13: "View as client" in the Share dialog. Opens a read-only preview in a new tab; the picker is only a list of links. */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { listPreviewTargets } from "@/server/preview-client-actions";

type Targets = Awaited<ReturnType<typeof listPreviewTargets>>;

export function ViewAsClient({ pageId }: { pageId: string }) {
  const t = useTranslations("share.viewAsClient");
  const [targets, setTargets] = useState<Targets | null>(null);
  const [pending, start] = useTransition();
  const link = "block min-h-11 rounded-sm px-2 py-2.5 text-sm text-ink-2 hover:bg-hover hover:text-ink";
  if (!targets)
    return (
      <Button variant="secondary" size="sm" className="max-[767px]:h-11" disabled={pending} onClick={() => start(async () => setTargets(await listPreviewTargets(pageId)))}>
        {t("title")}
      </Button>
    );
  return (
    <ul className="flex max-h-40 basis-full flex-col overflow-y-auto" aria-label={t("title")}>
      {targets.clients.map((c) => (
        <li key={c.id}>
          <a className={link} target="_blank" rel="noopener noreferrer" href={`/preview-client?as=${c.id}&page=${pageId}`}>{c.name} · {c.company}</a>
        </li>
      ))}
      {targets.others?.map((c) => (
        <li key={c.id}>
          <a className={link} target="_blank" rel="noopener noreferrer" href={`/preview-client?as=${c.id}&draft=${pageId}&page=${pageId}`}>{t("ifShared", { name: c.name })}</a>
        </li>
      ))}
      <li>
        <a className={link} target="_blank" rel="noopener noreferrer" href={`/preview-client?company=new&pages=${pageId}&page=${pageId}`}>{t("nobody")}</a>
      </li>
      {targets.companies.map((c) => (
        <li key={c.id}>
          <a className={link} target="_blank" rel="noopener noreferrer" href={`/preview-client?company=${c.id}&pages=${pageId}&page=${pageId}`}>{t("ifShared", { name: c.name })}</a>
        </li>
      ))}
    </ul>
  );
}

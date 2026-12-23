"use client";
/*
 * 7.3 MT-13: the export links of a meeting (the ••• menu and Share). A file holds the notes only. The first export asks once
 * whether to add the transcript; the answer is the person's own setting (Settings ▸ Meetings) and it is never asked again.
 */
import { useTranslations } from "next-intl";
import { useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { updateSettings } from "@/server/settings-actions";
import { OFFLINE, type Me, type View } from "./shared";

export function useExports(view: View, me: Me, fail: (m: string) => void): { links: (className: string) => ReactNode; dialog: ReactNode } {
  const t = useTranslations("meetings.page");
  const [picked, setPicked] = useState<"on" | "off" | null>(null);
  const [asking, setAsking] = useState<{ href: string; tab: boolean } | null>(null);
  const readable = view.scope.transcript && Boolean(view.transcript);
  const choice = picked ?? me.exportTranscript;
  const url = (href: string, on: boolean) => (on ? `${href}${href.includes("?") ? "&" : "?"}transcript=1` : href);
  const target = (tab: boolean) => (tab ? { target: "_blank", rel: "noopener" } : {});
  const answer = (v: "on" | "off") => {
    setPicked(v);
    setAsking(null);
    void updateSettings({ "meetings.exportTranscript": v }).then((r) => r.ok || fail(r.error), () => fail(OFFLINE));
  };
  const link = (href: string, label: string, tab: boolean, className: string) => (
    <a
      key={href}
      href={url(href, readable && choice === "on")}
      {...target(tab)}
      onClick={(e: MouseEvent) => {
        if (!readable || choice !== "ask") return;
        e.preventDefault();
        setAsking({ href, tab });
      }}
      className={className}
    >
      {label}
    </a>
  );
  const notes = `/api/meetings/${view.id}/notes`;
  return {
    links: (className) => (
      <>
        {view.summary && view.bodyOpen ? [link(`${notes}?format=file`, t("exportMarkdown"), false, className), link(`${notes}?format=doc`, t("exportWord"), false, className)] : null}
        {link(`/meetings/${view.id}/export`, t("exportPdf"), true, className)}
      </>
    ),
    // Real links, so the file or the new tab opens from the click itself and no pop-up blocker steps in.
    dialog: (
      <Dialog
        open={Boolean(asking)}
        onOpenChange={(o) => !o && setAsking(null)}
        className="max-w-sm"
        title={<span title={t("includeTip")}>{t("includeTranscript")}</span>}
        footer={
          asking ? (
            <>
              <Button asChild variant="secondary" className="pointer-coarse:min-h-11"><a href={asking.href} {...target(asking.tab)} onClick={() => answer("off")}>{t("notesOnly")}</a></Button>
              <Button asChild variant="secondary" className="pointer-coarse:min-h-11"><a href={url(asking.href, true)} {...target(asking.tab)} onClick={() => answer("on")}>{t("withTranscript")}</a></Button>
            </>
          ) : null
        }
      />
    ),
  };
}

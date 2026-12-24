"use client";
/*
 * 7.3 MT-13: the export links of a meeting (the ••• menu and Share). A file holds the notes only. The first export asks once
 * whether to add the transcript; the answer is the person's own setting (Settings ▸ Meetings) and it is never asked again.
 * "Export Google Doc" (24 Dec 2026) saves the notes to the person's own Drive: only for people who connected Google; without
 * the saving permission the row is the "Allow saving to Drive" link. Once saved the row is a link to the Doc (a real link, so
 * no pop-up blocker steps in), and a short notice with the same link shows at the bottom.
 */
import { useTranslations } from "next-intl";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { googleConnectUrl } from "@/lib/drive";
import { exportNotesToGoogleDoc } from "@/server/meeting-actions";
import { updateSettings } from "@/server/settings-actions";
import { act, OFFLINE, type Me, type View } from "./shared";

type Saved = { url: string; text: string };

export function useExports(view: View, me: Me, fail: (m: string) => void): { links: (className: string) => ReactNode; dialog: ReactNode } {
  const t = useTranslations("meetings.page");
  const [picked, setPicked] = useState<"on" | "off" | null>(null);
  const [asking, setAsking] = useState<{ href: string; tab: boolean } | "gdoc" | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [notice, setNotice] = useState<Saved | null>(null);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(id);
  }, [notice]);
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
  const toGoogle = async (transcript: boolean) => {
    if (saving) return; // a second click while the first runs
    setSaving(true);
    const r = await act(exportNotesToGoogleDoc(view.id, transcript), fail);
    setSaving(false);
    if (!r) return;
    const done = { url: r.url, text: r.outcome === "copy" ? t("googleDocCopy") : r.outcome === "updated" ? t("googleDocUpdated") : t("googleDocSaved") };
    setSaved(done);
    setNotice(done);
  };
  const row = (className: string) => cx(className, "w-full text-left");
  const google = (className: string) =>
    me.google === "off" || me.guest ? null : me.google === "allow" ? (
      <a key="gdoc" href={googleConnectUrl({ set: "drive_save", returnTo: `/meetings/${view.id}` })} className={cx(row(className), "flex-col items-start justify-center py-1")}>
        <span>{t("exportGoogleDoc")}</span>
        <span className="text-xs text-ink-3">{t("allowDrive")}</span>
      </a>
    ) : saved && !saving ? (
      <a key="gdoc" href={saved.url} target="_blank" rel="noopener" title={saved.text} onClick={() => setSaved(null)} className={row(className)}>{t("googleDocOpen")}</a>
    ) : (
      <button key="gdoc" type="button" disabled={saving} aria-busy={saving} onClick={() => (readable && choice === "ask" ? setAsking("gdoc") : void toGoogle(readable && choice === "on"))} className={cx(row(className), "disabled:text-ink-3")}>
        {saving ? t("googleDocSaving") : t("exportGoogleDoc")}
      </button>
    );
  const notes = `/api/meetings/${view.id}/notes`;
  return {
    links: (className) => (
      <>
        {view.summary && view.bodyOpen ? [link(`${notes}?format=file`, t("exportMarkdown"), false, className), link(`${notes}?format=doc`, t("exportWord"), false, className)] : null}
        {link(`/meetings/${view.id}/export`, t("exportPdf"), true, className)}
        {google(className)}
      </>
    ),
    // Real links, so the file or the new tab opens from the click itself and no pop-up blocker steps in.
    dialog: (
      <>
      {notice ? (
        <p role="status" aria-live="polite" className="toast-in fixed bottom-6 left-1/2 z-50 flex min-h-9 -translate-x-1/2 items-center gap-3 rounded-md bg-tooltip px-3 py-1.5 text-sm font-medium text-tooltip-ink shadow-lg">
          {notice.text}
          <a href={notice.url} target="_blank" rel="noopener" onClick={() => setNotice(null)} className="font-semibold text-tooltip-ink underline decoration-1 underline-offset-4">{t("googleDocOpenShort")}</a>
        </p>
      ) : null}
      <Dialog
        open={Boolean(asking)}
        onOpenChange={(o) => !o && setAsking(null)}
        className="max-w-sm"
        title={<span title={t("includeTip")}>{t("includeTranscript")}</span>}
        footer={
          asking === "gdoc" ? (
            <>
              <Button variant="secondary" className="pointer-coarse:min-h-11" onClick={() => (answer("off"), void toGoogle(false))}>{t("notesOnly")}</Button>
              <Button variant="secondary" className="pointer-coarse:min-h-11" onClick={() => (answer("on"), void toGoogle(true))}>{t("withTranscript")}</Button>
            </>
          ) : asking ? (
            <>
              <Button asChild variant="secondary" className="pointer-coarse:min-h-11"><a href={asking.href} {...target(asking.tab)} onClick={() => answer("off")}>{t("notesOnly")}</a></Button>
              <Button asChild variant="secondary" className="pointer-coarse:min-h-11"><a href={url(asking.href, true)} {...target(asking.tab)} onClick={() => answer("on")}>{t("withTranscript")}</a></Button>
            </>
          ) : null
        }
      />
      </>
    ),
  };
}

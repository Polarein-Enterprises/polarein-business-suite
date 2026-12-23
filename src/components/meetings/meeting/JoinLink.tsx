"use client";

/*
 * 7.3 phase B: the meeting's video link on its page, drawn as the Link card. Ready: platform, link, one Copy button, then an icon
 * row (tooltips, all visible) for editors: Share to attendees (in-app note), Share link to, Email the link, Email invitation, Regenerate, Change platform, Remove. Not ready: the plain reason and what to do. The chip is
 * draggable (data: the meeting id, never the link) so the attendee chips and the people list can take it as a drop (Attendees.tsx).
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button, IconButton } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconCopy, IconLink, IconRefresh, IconShare, IconTrash, IconVideo } from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { PLATFORM_IDS, PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { meetingPlatformStates } from "@/server/integration-actions";
import { regenerateJoinLink, removeJoinLink, shareJoinLink } from "@/server/meeting-actions";
import { stateText, type PlatformState } from "../start/PlatformPicker";
import { ShareLinkTo } from "./Attendees";
import { act, type View } from "./shared";
import { useCopy } from "@/lib/use-copy";

export const JOIN_LINK_DRAG_TYPE = "application/x-pbs-join-link";

export function JoinLink({ view, isAdmin, onChanged, fail }: { view: View; isAdmin: boolean; onChanged: () => void; fail: (m: string) => void }) {
  const copy = useCopy();
  const t = useTranslations("meetings.joinLink");
  const tp = useTranslations("meetings.platform");
  const m = view.meeting;
  const canEdit = view.level === "edit" || view.level === "full";
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState<string | null>(null);
  const [states, setStates] = useState<PlatformState[] | null>(null);
  const [menu, setMenu] = useState(false);
  if (m.status === "cancelled" || (m.platform === "none" && !canEdit)) return null;
  const others = view.attendees.filter((a) => a.userId && a.userId !== view.owner?.id).length;
  const create = async (p?: PlatformId) => {
    setMenu(false);
    const url = p === "other" ? window.prompt(t("prompt"))?.trim() : undefined;
    if (p === "other" && !url) return;
    setBusy(true);
    const r = await act(regenerateJoinLink(view.id, p, url), fail);
    setBusy(false);
    if (r && !r.ok) fail(r.message);
    onChanged();
  };
  const loadStates = () => states || void meetingPlatformStates().then((r) => r.ok && setStates(r.data as PlatformState[]));
  const pick = (
    <div role="menu" className="flex flex-col" onFocus={loadStates} onMouseEnter={loadStates}>
      {PLATFORM_IDS.filter((p) => !states || states.some((s) => s.id === p)).map((p) => {
        const st = states?.find((s) => s.id === p);
        return (
          <button key={p} type="button" role="menuitem" aria-label={p === "other" ? t("otherLink") : PLATFORM_LABEL[p]} onClick={() => void create(p)} className="flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover">
            <ServiceLogo id={SERVICE_FOR[p]} size={20} />
            <span className="flex-1" />
            {st ? <span className="text-xs text-ink-3">{stateText(st, tp)}</span> : null}
          </button>
        );
      })}
    </div>
  );
  const chooser = (trigger: React.ReactNode) => (
    <Popover open={menu} onOpenChange={(o) => (setMenu(o), o && loadStates())} className="w-56 p-1" trigger={trigger}>
      {pick}
    </Popover>
  );
  const card = "flex flex-col gap-3 rounded-md border border-line bg-surface-raised p-4";

  if (m.platformStatus === "ready" && m.joinUrl) {
    const url = m.joinUrl;
    const label = m.platform === "other" ? t("otherLink") : m.platform !== "none" ? t("platformLink", { name: PLATFORM_LABEL[m.platform as PlatformId] }) : t("videoLink");
    return (
      <section aria-label={label} className={card}>
        <div className="flex items-center gap-2">
          {m.platform !== "none" ? <ServiceLogo id={SERVICE_FOR[m.platform]} size={24} /> : <IconLink size={16} className="shrink-0 text-ink-3" />}
          <h3 className="text-md font-semibold text-ink">{label}</h3>
        </div>
        <div
          draggable={canEdit}
          title={canEdit ? t("drag") : undefined}
          onDragStart={(e) => (e.dataTransfer.setData(JOIN_LINK_DRAG_TYPE, view.id), (e.dataTransfer.effectAllowed = "copy"))}
          className={cx("flex min-w-0 items-center gap-1 rounded-sm bg-surface py-1 pr-1 pl-3 text-sm", canEdit && "cursor-grab active:cursor-grabbing")}
        >
          <a href={url} target="_blank" rel="noopener noreferrer" className="num min-w-0 flex-1 truncate text-ink-2 hover:underline">
            {url.replace(/^https:\/\//, "")}
          </a>
          <IconButton label={copied ? t("copied") : t("copy")} icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={() => void copy(url).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 2000)))} />
        </div>
        {canEdit ? (
          <div role="toolbar" aria-label={t("actions")} className="-mx-1.5 -my-1 flex flex-wrap items-center gap-0.5">
            {others > 0 ? <IconButton label={t("shareAttendees")} icon={<IconShare size={16} />} disabled={busy} onClick={() => void act(shareJoinLink(view.id), fail).then((r) => r && setShared(t("sent", { count: r.notified, who: t("person", { count: r.notified }) })))} /> : null}
            <ShareLinkTo view={view} fail={fail} onSaid={setShared} iconOnly />
            <ShareLinkTo view={view} fail={fail} email onSaid={setShared} iconOnly />
            {m.status === "scheduled" ? <ShareLinkTo view={view} fail={fail} invite onSaid={setShared} iconOnly /> : null}
            <IconButton label={t("regenerate")} icon={<IconRefresh size={16} />} disabled={busy} onClick={() => void create()} />
            {chooser(<IconButton label={t("change")} icon={<IconVideo size={16} />} disabled={busy} />)}
            <IconButton label={t("remove")} icon={<IconTrash size={16} />} disabled={busy} onClick={() => void act(removeJoinLink(view.id), fail).then((r) => r !== undefined && onChanged())} />
          </div>
        ) : null}
        {canEdit && m.platformError?.startsWith("Reconnect Google") ? (
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="text-danger-ink">{m.platformError}</span>
            <a href={`/api/connections/google?return=${encodeURIComponent(`/meetings/${view.id}`)}`} className="font-medium text-accent-text underline-offset-4 hover:underline">
              {t("reconnect")}
            </a>
          </p>
        ) : null}
        {shared ? <span role="status" className="text-sm text-ink-3">{shared}</span> : null}
      </section>
    );
  }

  const text =
    m.platformStatus === "pending" || busy
      ? t("creating")
      : m.platformStatus === "needs_connection" || m.platformStatus === "failed"
        ? (m.platformError ?? t("failed"))
        : t("none");
  const needsConnect = m.platformStatus === "needs_connection" && m.platform === "google_meet" && !m.platformError?.includes("Keys & connections");
  const reconnect = m.platformError?.startsWith("Reconnect Google");
  return (
    <section aria-label={t("videoLink")} className={cx(card, "flex-row flex-wrap items-center gap-2 text-sm", m.platformStatus === "failed" ? "text-danger-ink" : "text-ink-3")}>
      <IconLink size={14} className="shrink-0" />
      <span>{text}</span>
      {m.platformStatus === "needs_connection" && !needsConnect && isAdmin ? (
        <a href="/settings/organisation/keys" className="font-medium text-accent-text underline-offset-4 hover:underline">
          {t("openKeys")}
        </a>
      ) : null}
      {needsConnect ? (
        <a href={`/api/connections/google?return=${encodeURIComponent(`/meetings/${view.id}`)}`} className="font-medium text-accent-text underline-offset-4 hover:underline">
          {reconnect ? t("reconnect") : t("connect")}
        </a>
      ) : null}
      {canEdit && m.platformStatus === "failed" && m.platform !== "none" ? (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void create()}>
          {t("tryAgain")}
        </Button>
      ) : null}
      {canEdit ? chooser(<Button size="sm" variant="secondary" disabled={busy}>{m.platformStatus === "none" ? t("add") : t("another")}</Button>) : null}
      {canEdit && m.status === "scheduled" ? <ShareLinkTo view={view} fail={fail} invite onSaid={setShared} /> : null}
      {shared ? <span role="status" className="text-sm text-ink-3">{shared}</span> : null}
    </section>
  );
}

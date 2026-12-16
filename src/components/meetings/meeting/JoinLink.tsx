"use client";

/*
 * 7.3 phase B: the meeting's video link on its page. Ready: platform, link, Copy, Open, Share to attendees (in-app
 * note), and for editors Regenerate, Change platform, Remove. Not ready: the plain reason and what to do. The chip is
 * draggable (data: the meeting id, never the link) so the attendee chips and the people list can take it as a drop (Attendees.tsx).
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconCopy, IconLink } from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { PLATFORM_IDS, PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { meetingPlatformStates } from "@/server/integration-actions";
import { regenerateJoinLink, removeJoinLink, shareJoinLink } from "@/server/meeting-actions";
import { stateText, type PlatformState } from "../start/PlatformPicker";
import { ShareLinkTo } from "./Attendees";
import { act, type View } from "./shared";

export const JOIN_LINK_DRAG_TYPE = "application/x-pbs-join-link";

export function JoinLink({ view, isAdmin, onChanged, fail }: { view: View; isAdmin: boolean; onChanged: () => void; fail: (m: string) => void }) {
  const m = view.meeting;
  const canEdit = view.level === "edit" || view.level === "full";
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState<string | null>(null);
  const [states, setStates] = useState<PlatformState[] | null>(null);
  const [menu, setMenu] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  if (m.status === "cancelled" || (m.platform === "none" && !canEdit)) return null;
  const others = view.attendees.filter((a) => a.userId && a.userId !== view.owner?.id).length;
  const create = async (p?: PlatformId) => {
    setMenu(false);
    const url = p === "other" ? window.prompt("Paste the meeting link (https://…)")?.trim() : undefined;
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
          <button key={p} type="button" role="menuitem" aria-label={PLATFORM_LABEL[p]} onClick={() => void create(p)} className="flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover">
            <ServiceLogo id={SERVICE_FOR[p]} size={20} />
            <span className="flex-1" />
            {st ? <span className="text-xs text-ink-3">{stateText(st)}</span> : null}
          </button>
        );
      })}
    </div>
  );
  const chooser = (label: string) => (
    <Popover open={menu} onOpenChange={(o) => (setMenu(o), o && loadStates())} className="w-56 p-1" trigger={<Button size="sm" variant="ghost" disabled={busy}>{label}</Button>}>
      {pick}
    </Popover>
  );

  if (m.platformStatus === "ready" && m.joinUrl) {
    const url = m.joinUrl;
    return (
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <div
          draggable={canEdit}
          title={canEdit ? "Drag onto a person to send them the link" : undefined}
          onDragStart={(e) => (e.dataTransfer.setData(JOIN_LINK_DRAG_TYPE, view.id), (e.dataTransfer.effectAllowed = "copy"))}
          className="flex min-w-0 max-w-full cursor-grab items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm active:cursor-grabbing"
        >
          {m.platform !== "none" ? <ServiceLogo id={SERVICE_FOR[m.platform]} size={20} /> : <IconLink size={14} className="shrink-0 text-ink-3" />}
          <a href={url} target="_blank" rel="noopener noreferrer" className="num min-w-0 truncate text-ink-2 hover:underline">
            {url.replace(/^https:\/\//, "")}
          </a>
        </div>
        <Button size="sm" variant="secondary" icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={() => void navigator.clipboard.writeText(url).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}>
          {copied ? "Copied" : "Copy video link"}
        </Button>
        {canEdit ? (
          <Button size="sm" variant="ghost" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
            {moreOpen ? "Fewer options" : "Link options"}
          </Button>
        ) : null}
        {canEdit && moreOpen ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            {others > 0 ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(shareJoinLink(view.id), fail).then((r) => r && setShared(`Sent to ${r.notified} ${r.notified === 1 ? "person" : "people"} in PBS.`))}>
                Share to attendees
              </Button>
            ) : null}
            <ShareLinkTo view={view} fail={fail} onSaid={setShared} />
            <ShareLinkTo view={view} fail={fail} email onSaid={setShared} />
            {m.status === "scheduled" ? <ShareLinkTo view={view} fail={fail} invite onSaid={setShared} /> : null}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void create()}>
              Regenerate
            </Button>
            {chooser("Change platform")}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(removeJoinLink(view.id), fail).then((r) => r !== undefined && onChanged())}>
              Remove
            </Button>
          </div>
        ) : null}
        {canEdit && m.platformError?.startsWith("Reconnect Google") ? (
          <>
            <span className="text-sm text-danger-ink">{m.platformError}</span>
            <a href={`/api/connections/google?return=${encodeURIComponent(`/meetings/${view.id}`)}`} className="text-sm font-medium text-accent-text underline-offset-4 hover:underline">
              Reconnect Google
            </a>
          </>
        ) : null}
        {shared ? <span role="status" className="text-sm text-ink-3">{shared}</span> : null}
      </div>
    );
  }

  const text =
    m.platformStatus === "pending" || busy
      ? "Creating the link…"
      : m.platformStatus === "needs_connection" || m.platformStatus === "failed"
        ? (m.platformError ?? "The link couldn't be created.")
        : "No video link yet.";
  const needsConnect = m.platformStatus === "needs_connection" && m.platform === "google_meet" && !m.platformError?.includes("Keys & connections");
  const reconnect = m.platformError?.startsWith("Reconnect Google");
  return (
    <div className={cx("mt-1 flex flex-wrap items-center gap-2 text-sm", m.platformStatus === "failed" ? "text-danger-ink" : "text-ink-3")}>
      <IconLink size={14} className="shrink-0" />
      <span>{text}</span>
      {m.platformStatus === "needs_connection" && !needsConnect && isAdmin ? (
        <a href="/settings/organisation/keys" className="font-medium text-accent-text underline-offset-4 hover:underline">
          Open Keys &amp; connections
        </a>
      ) : null}
      {needsConnect ? (
        <a href={`/api/connections/google?return=${encodeURIComponent(`/meetings/${view.id}`)}`} className="font-medium text-accent-text underline-offset-4 hover:underline">
          {reconnect ? "Reconnect Google" : "Connect Google"}
        </a>
      ) : null}
      {canEdit && m.platformStatus === "failed" && m.platform !== "none" ? (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void create()}>
          Try again
        </Button>
      ) : null}
      {canEdit ? chooser(m.platformStatus === "none" ? "Add a video link" : "Use another platform") : null}
      {canEdit && m.status === "scheduled" ? <ShareLinkTo view={view} fail={fail} invite onSaid={setShared} /> : null}
      {shared ? <span role="status" className="text-sm text-ink-3">{shared}</span> : null}
    </div>
  );
}

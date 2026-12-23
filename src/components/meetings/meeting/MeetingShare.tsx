"use client";

/*
 * 7.3 phase C: Share for a meeting. People (members and, where the organisation allows it, clients), groups (teams), teamspaces, the
 * link (it opens only for people who already have access), and for each person what they can see: the summary always,
 * then action items, enhanced notes, transcript, audio, agenda, join link and attendee names. "View as client" shows a
 * client's page from the same data before anything is shared. Owner only. Server: src/server/meetings/sharing.ts.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Input } from "@/components/ui/Input";
import { IconCheck, IconCopy, IconUsers, IconWorkspace } from "@/components/ui/icons";
import { getPickerData, getShareTargets, getSharing, previewAsClient, removeShare, shareMeeting, updateShare } from "@/server/meeting-actions";
import { rankPeople } from "@/lib/people-search";
import { act, type View } from "./shared";
import { useCopy } from "@/lib/use-copy";

type Sharing = Extract<Awaited<ReturnType<typeof getSharing>>, { ok: true }>["data"];
type Row = Sharing["shares"][number];
type Picker = Extract<Awaited<ReturnType<typeof getPickerData>>, { ok: true }>["data"];
type Targets = Extract<Awaited<ReturnType<typeof getShareTargets>>, { ok: true }>["data"];
type Preview = Extract<Awaited<ReturnType<typeof previewAsClient>>, { ok: true }>["data"];
type ScopeKey = keyof Row["scope"];

const PARTS: ScopeKey[] = ["action_items", "agenda", "join_link", "attendees", "notes", "transcript", "audio"];
const LEVELS = ["view", "comment", "edit"] as const;
const RANK = { view: 0, comment: 1, edit: 2 } as const;

export function MeetingShare({ view, fail }: { view: View; fail: (m: string) => void }) {
  const t = useTranslations("meetings.share");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t("share")}</Button>
      {open ? <ShareDialog view={view} fail={fail} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ShareDialog({ view, fail, onClose }: { view: View; fail: (m: string) => void; onClose: () => void }) {
  const copy = useCopy();
  const t = useTranslations("meetings.share");
  const [data, setData] = useState<Sharing | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [level, setLevel] = useState<(typeof LEVELS)[number]>("view");
  const [targets, setTargets] = useState<Targets | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ name: string; data: Preview } | null>(null);
  const load = useCallback(() => void act(getSharing(view.id), fail).then((d) => d && setData(d)), [view.id, fail]);
  useEffect(() => {
    load();
    void act(getPickerData(), fail).then((d) => d && setPicker(d));
    void act(getShareTargets(), fail).then((d) => d && setTargets(d));
  }, [load, fail]);
  const run = async <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>, done?: string) => {
    setBusy(true);
    setMsg(null);
    const r = await act(p, fail);
    setBusy(false);
    if (r !== undefined) (load(), done && setMsg(done));
    return r;
  };
  const sharedIds = new Set((data?.shares ?? []).map((s) => s.id).concat(view.owner ? [view.owner.id] : []));
  const cap = data?.limits.clientMaxLevel ?? "comment";

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl"
      title={<span title={t("titleTip")}>{t("title", { title: view.title || t("untitled") })}</span>}
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
            onClick={() => void copy(`${window.location.origin}/meetings/${view.id}`).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
          >
            {copied ? t("copied") : t("copyLink")}
          </Button>
          <span className="text-sm text-ink-3">{t("linkHint")}</span>
        </div>

        <section aria-label={t("addLabel")} className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-ink">{t("shareWith")}</h3>
            <label className="flex items-center gap-1.5 text-sm text-ink-2">
              {t("access")}
              <select aria-label={t("accessLevel")} value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className="h-7 rounded-sm border border-line-input bg-surface px-1.5 text-sm">
                {LEVELS.map((l) => <option key={l} value={l}>{t(`level.${l}`)}</option>)}
              </select>
            </label>
          </div>
          {picker && targets ? (
            <SharePicker
              people={picker.people.filter((p) => p.id !== view.owner?.id)}
              groups={targets.groups}
              teamspaces={targets.teamspaces}
              exclude={sharedIds}
              busy={busy}
              hint={
                picker.canShareWithClients
                  ? t("clientHint", { level: t(`level.${picker.clientMaxLevel}`) })
                  : t("noClients")
              }
              onConfirm={(picked) => void run(shareMeeting(view.id, { principals: picked, level }), t("sharedWith", { count: picked.length, who: t("personOrGroup", { count: picked.length }) }))}
            />
          ) : (
            <p className="text-sm text-ink-3">{t("loading")}</p>
          )}
        </section>

        {msg ? <p role="status" className="text-sm text-ink-3">{msg}</p> : null}

        <section aria-label={t("who")} className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-ink">{t("who")}</h3>
          <p className="text-sm text-ink-2">{t("ownerFull", { name: view.owner?.name ?? t("theOwner") })}</p>
          {data && !data.shares.length ? <p className="text-sm text-ink-3">{t("nobody")}</p> : null}
          {data?.shares.map((r) => (
            <ShareRow
              key={r.shareId}
              r={r}
              today={data.today}
              cap={cap}
              busy={busy}
              onLevel={(l) => void run(updateShare(view.id, r.shareId, { level: l }))}
              onScope={(k, v) => {
                if (k === "audio" && v && r.guest && !confirm(t("audioWarning"))) return;
                void run(updateShare(view.id, r.shareId, { scope: { [k]: v } }));
              }}
              onEnds={(d) => void run(updateShare(view.id, r.shareId, { expiresOn: d || null }))}
              onRemove={() => void run(removeShare(view.id, r.shareId), t("removed", { name: r.name }))}
              onPreview={() => void act(previewAsClient(view.id, r.scope), fail).then((p) => p && setPreview({ name: r.name, data: p }))}
            />
          ))}
        </section>

        {preview ? <ClientPreview name={preview.name} p={preview.data} onClose={() => setPreview(null)} /> : (
          <Button size="sm" variant="ghost" className="w-fit" onClick={() => void act(previewAsClient(view.id, {}), fail).then((p) => p && setPreview({ name: t("newClient"), data: p }))}>
            {t("viewAsClient")}
          </Button>
        )}
      </div>
    </Dialog>
  );
}

function ShareRow({ r, today, cap, busy, onLevel, onScope, onEnds, onRemove, onPreview }: { r: Row; today: string; cap: "view" | "comment" | "edit"; busy: boolean; onLevel: (l: Row["level"]) => void; onScope: (k: ScopeKey, v: boolean) => void; onEnds: (d: string) => void; onRemove: () => void; onPreview: () => void }) {
  const t = useTranslations("meetings.share");
  const [more, setMore] = useState(r.guest);
  const levels = LEVELS.filter((l) => !r.guest || RANK[l] <= RANK[cap]);
  return (
    <div className="flex flex-col gap-1.5 rounded-sm bg-surface-sunken px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink">
          <span className="mr-2 inline-grid size-5 place-items-center align-middle text-ink-3" role="img" aria-label={t(`kind.${r.kind}`)}>
            {r.kind === "user" ? <Avatar name={r.name} /> : r.kind === "team" ? <IconUsers size={14} /> : <IconWorkspace size={14} />}
          </span>
          {r.name}
          {r.guest ? <span className="ml-1.5 rounded-full bg-surface px-1.5 py-0.5 text-xs text-ink-2">{t("client")}</span> : null}
          {r.kind !== "user" ? <span className="ml-1.5 text-xs text-ink-3">{t(`kind.${r.kind}`)} · {t("members", { count: r.members ?? "", who: t("member", { count: r.members ?? 0 }) })}</span> : null}
        </span>
        <select aria-label={t("accessFor", { name: r.name })} value={r.level} disabled={busy} onChange={(e) => onLevel(e.target.value as Row["level"])} className="h-7 rounded-sm border border-line-input bg-surface px-1 text-sm">
          {levels.map((l) => <option key={l} value={l}>{t(`level.${l}`)}</option>)}
          {!levels.includes(r.level as (typeof LEVELS)[number]) ? <option value={r.level}>{t(`level.${r.level}`)}</option> : null}
        </select>
        <Button size="sm" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? t("hide") : t("whatSee")}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove}>{t("remove")}</Button>
      </div>
      {more ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="sr-only">{t("canSee", { name: r.name })}</legend>
          <span className="text-xs text-ink-3">{t("summaryAlways")}</span>
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {PARTS.map((k) => (
              <label key={k} className="flex min-h-6 items-center gap-1.5 text-sm text-ink-2 pointer-coarse:min-h-9">
                <input type="checkbox" checked={r.scope[k]} disabled={busy} onChange={(e) => onScope(k, e.target.checked)} className="accent-(--color-accent)" />
                {t(`part.${k}`)}
              </label>
            ))}
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm text-ink-2">
              {t("endsOn")}
              <input type="date" aria-label={t("endDate", { name: r.name })} value={r.expiresOn ?? ""} min={today} onChange={(e) => onEnds(e.target.value)} className="h-7 rounded-sm border border-line-input bg-surface px-1 text-sm" />
            </label>
            {r.guest ? <Button size="sm" variant="ghost" onClick={onPreview}>{t("viewAs", { name: r.name })}</Button> : null}
          </span>
          {r.shareAgain ? <p className="text-xs text-warning-ink">{t("shareAgain")}</p> : null}
          {r.guest && r.scope.audio ? <p className="text-xs text-warning-ink">{t("audioNote")}</p> : null}
        </fieldset>
      ) : null}
    </div>
  );
}

/** What a client would be shown, from the server: parts that are off carry no content. */
function ClientPreview({ name, p, onClose }: { name: string; p: Preview; onClose: () => void }) {
  const t = useTranslations("meetings.share");
  return (
    <section aria-label={t("viewAsClient")} className="flex flex-col gap-2 rounded-md border border-line p-3">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-medium text-ink">{t("sees", { name })}</h3>
        <Button size="sm" variant="ghost" onClick={onClose}>{t("closePreview")}</Button>
      </div>
      <p className="text-base font-semibold text-ink">{p.title || t("untitled")}</p>
      <ul className="flex flex-wrap gap-1.5" aria-label={t("parts")}>
        {p.parts.map((x) => (
          <li key={x.id} className={cx("rounded-full px-2 py-0.5 text-xs", x.on ? "bg-active text-ink" : "bg-surface-sunken text-ink-3 line-through")}>
            {t(`previewPart.${x.id}`)}
            <span className="sr-only">{x.on ? t("shown") : t("hidden")}</span>
          </li>
        ))}
      </ul>
      {p.summary?.overview ? <p className="text-sm text-ink-2">{p.summary.overview}</p> : <p className="text-sm text-ink-3">{t("summaryLater")}</p>}
      {p.actionItems.length ? <ul className="list-disc pl-5 text-sm text-ink-2">{p.actionItems.map((a, i) => <li key={i}>{a}</li>)}</ul> : null}
      {p.agenda ? <p className="text-sm text-ink-2"><span className="text-ink-3">{t("agenda")}</span>{p.agenda}</p> : null}
      {p.joinUrl ? <p className="text-sm text-ink-2"><span className="text-ink-3">{t("join")}</span>{p.joinUrl}</p> : null}
      {p.attendees.length ? <p className="text-sm text-ink-2"><span className="text-ink-3">{t("with")}</span>{p.attendees.join(", ")}</p> : null}
    </section>
  );
}

type Pick = { kind: "user" | "team" | "teamspace"; id: string };
type Option = Pick & { name: string; sub: string; email?: string; guest?: boolean };

/** One search box over People, Groups and Teamspaces; click toggles, the share button sends everything picked at once. */
function SharePicker({ people, groups, teamspaces, exclude, busy, hint, onConfirm }: { people: Picker["people"]; groups: Targets["groups"]; teamspaces: Targets["teamspaces"]; exclude: ReadonlySet<string>; busy: boolean; hint: string; onConfirm: (p: Pick[]) => void }) {
  const t = useTranslations("meetings.share");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Option[]>([]);
  const key = (o: Pick) => `${o.kind}:${o.id}`;
  const on = new Set(sel.map(key));
  const n = (c: number) => t("members", { count: c, who: t("member", { count: c }) });
  const sections: { title: string; items: Option[] }[] = [
    { title: t("people"), items: rankPeople(people.filter((p) => !exclude.has(p.id)), q, (p) => [p.name, p.email]).map((p) => ({ kind: "user" as const, id: p.id, name: p.name, sub: "", email: p.email, guest: p.guest })) },
    { title: t("groups"), items: rankPeople(groups.filter((g) => !exclude.has(g.id)), q, (g) => [g.name]).map((g) => ({ kind: "team" as const, id: g.id, name: g.name, sub: n(g.members) })) },
    { title: t("teamspaces"), items: rankPeople(teamspaces.filter((s) => !exclude.has(s.id)), q, (s) => [s.name]).map((s) => ({ kind: "teamspace" as const, id: s.id, name: s.name, sub: n(s.members) })) },
  ];
  const toggle = (o: Option) => setSel((c) => (c.some((x) => key(x) === key(o)) ? c.filter((x) => key(x) !== key(o)) : [...c, o]));
  const send = () => sel.length && !busy && (onConfirm(sel.map(({ kind, id }) => ({ kind, id }))), setSel([]));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1 rounded-sm border border-line-input bg-surface px-1.5 py-1">
        {sel.map((o) => (
          <button key={key(o)} type="button" aria-label={t("deselect", { name: o.name })} onClick={() => toggle(o)} className="inline-flex h-6 items-center gap-1 rounded-full bg-active px-2 text-xs text-ink">
            {o.kind === "team" ? <IconUsers size={12} /> : o.kind === "teamspace" ? <IconWorkspace size={12} /> : null}
            {o.name}
          </button>
        ))}
        <Input type="search" aria-label={t("search")} placeholder={t("add")} value={q} autoFocus onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), send())} className="min-w-40 flex-1 border-0" />
      </div>
      <div className="flex max-h-56 flex-col overflow-y-auto rounded-sm p-0.5">
        {sections.map((sec) => (sec.items.length ? (
          <div key={sec.title} role="group" aria-label={sec.title}>
            <h4 className="px-2 pt-1.5 pb-0.5 text-xs text-ink-3">{sec.title}</h4>
            {sec.items.map((o) => (
              <label key={key(o)} className={cx("flex min-h-8 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink pointer-coarse:min-h-11", on.has(key(o)) ? "bg-active" : "hover:bg-hover")}>
                <input type="checkbox" checked={on.has(key(o))} onChange={() => toggle(o)} className="size-4 shrink-0 accent-(--color-accent)" />
                <span className="grid size-6 shrink-0 place-items-center text-ink-3" role="img" aria-label={t(`kind.${o.kind}`)}>
                  {o.kind === "user" ? <Avatar name={o.name} /> : o.kind === "team" ? <IconUsers size={16} /> : <IconWorkspace size={16} />}
                </span>
                <span className="min-w-0 flex-1 truncate">{o.name}{o.sub ? <span className="ml-1.5 text-xs text-ink-3">{o.sub}</span> : null}</span>
                {o.guest ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">{t("client")}</span> : null}
              </label>
            ))}
          </div>
        ) : null))}
        {sections.every((x) => !x.items.length) ? <p className="px-2 py-1.5 text-sm text-ink-3">{t("noMatch")}</p> : null}
      </div>
      <p className="text-xs text-ink-3">{hint}</p>
      <Button size="sm" disabled={!sel.length || busy} onClick={send} className="self-end">
        {sel.length ? t("shareCount", { count: sel.length }) : t("share")}
      </Button>
    </div>
  );
}

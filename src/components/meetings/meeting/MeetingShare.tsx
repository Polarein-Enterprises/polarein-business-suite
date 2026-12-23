"use client";

/*
 * 7.3 phase C: Share for a meeting, laid out like Claude's: Copy link beside the title; one field that takes people, groups,
 * teamspaces and email addresses (an address without an account becomes a guest); who has access and what each sees; general
 * access; export. The link opens the meeting's page, only for people who have access. "Email the notes" sends that link and the
 * notes, in the font picked in Settings ▸ Meetings, from the sender's own Gmail. "View as client" shows a client's page from
 * the same data before anything is shared. Owner only. Server: src/server/meetings/sharing.ts and notes-mail.ts.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { Avatar } from "@/components/settings/org/TeamChip";
import { IconCheck, IconChevronRight, IconDownload, IconLink, IconLock, IconMail, IconUsers, IconWorkspace } from "@/components/ui/icons";
import { getPickerData, getShareTargets, getSharing, previewAsClient, removeShare, shareMeeting, updateShare } from "@/server/meeting-actions";
import { drawNotes, itemsFrom, type Picture } from "@/lib/meetings/notes-image";
import { HANDWRITTEN, notesFaces } from "@/lib/page-fonts";
import { rankPeople } from "@/lib/people-search";
import { errorText } from "@/lib/refusal";
import { isEmail, splitAddresses } from "@/lib/send";
import { act, OFFLINE, type View } from "./shared";
import { useCopy } from "@/lib/use-copy";

type Sharing = Extract<Awaited<ReturnType<typeof getSharing>>, { ok: true }>["data"];
type Row = Sharing["shares"][number];
type Picker = Extract<Awaited<ReturnType<typeof getPickerData>>, { ok: true }>["data"];
type Targets = Extract<Awaited<ReturnType<typeof getShareTargets>>, { ok: true }>["data"];
type Preview = Extract<Awaited<ReturnType<typeof previewAsClient>>, { ok: true }>["data"];
type ScopeKey = keyof Row["scope"];
type Access = (typeof LEVELS)[number];

const PARTS: ScopeKey[] = ["action_items", "agenda", "join_link", "attendees", "notes", "transcript", "audio"];
const LEVELS = ["view", "comment", "edit"] as const;
const RANK = { view: 0, comment: 1, edit: 2 } as const;

/** The server's own words; a lost connection is a TypeError with the browser's words, which nobody should read. */
const why = (e: unknown, fallback: string) => (e instanceof TypeError ? fallback : errorText(e, fallback));

/** The notes as this person's browser draws them for an email. */
async function notesPictures(meetingId: string, font: string): Promise<Picture[]> {
  const r = await fetch(`/api/meetings/${meetingId}/notes?format=doc`);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? OFFLINE);
  const f = notesFaces(font);
  return drawNotes(itemsFrom(await r.text()), { ...f, text: f.text ?? "var(--font-editor, var(--font-global))", hand: font === HANDWRITTEN.id });
}

export function MeetingShare({ view, font, exports, fail }: { view: View; font: string; exports: ReactNode; fail: (m: string) => void }) {
  const t = useTranslations("meetings.share");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t("share")}</Button>
      {open ? <ShareDialog view={view} font={font} exports={exports} fail={fail} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ShareDialog({ view, font, exports, fail, onClose }: { view: View; font: string; exports: ReactNode; fail: (m: string) => void; onClose: () => void }) {
  const copy = useCopy();
  const t = useTranslations("meetings.share");
  const [data, setData] = useState<Sharing | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ name: string; data: Preview } | null>(null);
  // Refusals show in the dialog, not behind it.
  const refuse = useCallback((text: string) => setMsg({ text, bad: true }), []);
  const load = useCallback(() => act(getSharing(view.id), fail).then((d) => d && setData(d)), [view.id, fail]);
  useEffect(() => {
    void load();
    void act(getPickerData(), fail).then((d) => d && setPicker(d));
    void act(getShareTargets(), fail).then((d) => d && setTargets(d));
  }, [load, fail]);
  const run = async <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>, done?: string) => {
    setBusy(true);
    setMsg(null);
    const r = await act(p, refuse);
    setBusy(false);
    if (r !== undefined) (void load(), done && setMsg({ text: done }));
    return r;
  };

  /** Share with everyone who has no access yet, then email the notes to the people picked. */
  const send = async (picked: Option[], level: Access, mail: boolean) => {
    const fresh = picked.filter((o) => !o.access);
    const emails = fresh.filter((o) => o.kind === "email").map((o) => o.id);
    const principals = fresh.flatMap((o) => (o.kind === "email" ? [] : [{ kind: o.kind, id: o.id }]));
    const shared = fresh.length ? t("sharedWith", { count: fresh.length, who: t("personOrGroup", { count: fresh.length }) }) : "";
    if (fresh.length && (await run(shareMeeting(view.id, { principals, emails, level }), shared)) === undefined) return false;
    if (emails.length) void act(getPickerData(), fail).then((d) => d && setPicker(d));
    const to = picked.filter((o) => o.kind === "user" || o.kind === "email").map((o) => o.id);
    if (!mail || !to.length) return true;
    setBusy(true);
    try {
      const form = new FormData();
      form.set("to", JSON.stringify(to));
      form.set("subject", t("subject", { title: view.title || t("untitled") }));
      for (const p of await notesPictures(view.id, font)) (form.append("picture", p.blob, "notes.png"), form.append("alt", p.alt));
      const r = await fetch(`/api/meetings/${view.id}/notes`, { method: "POST", body: form });
      const d = (await r.json().catch(() => null)) as { sent: number; failed: string[]; error: string | null } | null;
      if (!r.ok || !d) throw new Error(d?.error ?? t("couldntEmail"));
      const sent = d.sent ? t("emailed", { count: d.sent }) : "";
      setMsg({ text: [shared, sent, d.failed.length ? t("emailFailed", { who: d.failed.join(", "), error: d.error ?? "" }) : ""].filter(Boolean).join(" "), bad: d.failed.length > 0 });
      return !d.failed.length;
    } catch (e) {
      setMsg({ text: [shared, why(e, t("couldntEmail"))].filter(Boolean).join(" "), bad: true });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sharedIds = new Set((data?.shares ?? []).map((s) => s.id));
  // A Viewer can still be given more here; anyone else on the meeting already edits it.
  const attendees = view.attendees.filter((a) => a.userId && a.userId !== view.owner?.id && !sharedIds.has(a.userId));
  const access = new Set([...sharedIds, ...(view.owner ? [view.owner.id] : []), ...attendees.filter((a) => a.role !== "viewer").map((a) => a.userId!)]);
  const cap = data?.limits.clientMaxLevel ?? "comment";

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl"
      title={<span title={t("titleTip")} className="block truncate">{t("title", { title: view.title || t("untitled") })}</span>}
      action={
        <Button
          size="sm"
          variant="ghost"
          className="-my-0.5 pointer-coarse:-my-2.5 pointer-coarse:min-h-11"
          icon={copied ? <IconCheck size={14} /> : <IconLink size={14} />}
          onClick={() => void copy(`${window.location.origin}/meetings/${view.id}`).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
        >
          {copied ? t("copied") : t("copyLink")}
        </Button>
      }
    >
      <div className="flex min-w-0 flex-col gap-5">
        {picker && targets && data ? (
          <SharePicker view={view} font={font} picker={picker} targets={targets} shared={sharedIds} access={access} busy={busy} refuse={refuse} onSend={send} />
        ) : (
          <p className="text-sm text-ink-3">{t("loading")}</p>
        )}

        {msg ? <p role={msg.bad ? "alert" : "status"} className={cx("text-sm", msg.bad ? "text-danger-ink" : "text-ink-2")}>{msg.text}</p> : null}

        <section aria-label={t("who")} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-ink">{t("who")}</h3>
          {view.owner ? <Person name={view.owner.name} note={view.isOwner ? t("you") : undefined} right={t("owner")} /> : null}
          {attendees.map((a) => <Person key={a.id} name={a.name} right={t(a.role === "viewer" ? "level.view" : "level.edit")} />)}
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
              onPreview={() => void act(previewAsClient(view.id, r.scope), refuse).then((p) => p && setPreview({ name: r.name, data: p }))}
            />
          ))}
          {preview ? null : (
            <Button size="sm" variant="ghost" className="-ml-2.5 w-fit pointer-coarse:min-h-11" onClick={() => void act(previewAsClient(view.id, {}), refuse).then((p) => p && setPreview({ name: t("newClient"), data: p }))}>
              {t("viewAsClient")}
            </Button>
          )}
        </section>
        {preview ? <ClientPreview name={preview.name} p={preview.data} onClose={() => setPreview(null)} /> : null}

        <section aria-label={t("generalAccess")} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-ink">{t("generalAccess")}</h3>
          <p className="flex min-h-9 items-center gap-2.5 text-sm text-ink-2"><span className="grid size-6 place-items-center text-ink-3"><IconLock size={16} /></span>{t("onlyInvited")}</p>
        </section>

        <details className="group border-t border-line pt-2">
          <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2.5 rounded-sm text-sm text-ink hover:bg-hover pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <span className="grid size-6 place-items-center text-ink-3"><IconDownload size={16} /></span>
            <span className="flex-1">{t("export")}</span>
            <IconChevronRight size={14} className="mr-1 text-ink-3 transition-transform group-open:rotate-90" />
          </summary>
          <div className="flex flex-col pl-6.5">{exports}</div>
        </details>
      </div>
    </Dialog>
  );
}

function Person({ name, note, right }: { name: string; note?: string; right: string }) {
  return (
    <p className="flex min-h-9 items-center gap-2.5 text-sm text-ink">
      <span className="grid size-6 shrink-0 place-items-center"><Avatar name={name} /></span>
      <span className="min-w-0 flex-1 truncate">{name}{note ? <span className="ml-1.5 text-ink-3">{note}</span> : null}</span>
      <span className="shrink-0 text-ink-3">{right}</span>
    </p>
  );
}

function ShareRow({ r, today, cap, busy, onLevel, onScope, onEnds, onRemove, onPreview }: { r: Row; today: string; cap: "view" | "comment" | "edit"; busy: boolean; onLevel: (l: Row["level"]) => void; onScope: (k: ScopeKey, v: boolean) => void; onEnds: (d: string) => void; onRemove: () => void; onPreview: () => void }) {
  const t = useTranslations("meetings.share");
  const [more, setMore] = useState(r.guest);
  const levels = LEVELS.filter((l) => !r.guest || RANK[l] <= RANK[cap]);
  return (
    <div className="flex flex-col">
      {/* Phone: the name and Remove on one line, the access and what they see under the name. */}
      <div className="flex min-h-9 flex-wrap items-center gap-x-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink">
          <span className="mr-2.5 inline-grid size-6 place-items-center align-middle text-ink-3" role="img" aria-label={t(`kind.${r.kind}`)}>
            {r.kind === "user" ? <Avatar name={r.name} /> : r.kind === "team" ? <IconUsers size={16} /> : <IconWorkspace size={16} />}
          </span>
          {r.name}
          {r.guest ? <span className="ml-1.5 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">{t("client")}</span> : null}
          {r.kind !== "user" ? <span className="ml-1.5 text-xs text-ink-3">{t(`kind.${r.kind}`)} · {t("members", { count: r.members ?? "", who: t("member", { count: r.members ?? 0 }) })}</span> : null}
        </span>
        <span className="order-3 flex basis-full items-center gap-2 pb-1 pl-8.5 sm:order-none sm:basis-auto sm:pb-0 sm:pl-0">
        <select aria-label={t("accessFor", { name: r.name })} value={r.level} disabled={busy} onChange={(e) => onLevel(e.target.value as Row["level"])} className="h-7 rounded-sm border border-line-input bg-field px-1.5 text-sm text-ink pointer-coarse:h-11">
          {levels.map((l) => <option key={l} value={l}>{t(`level.${l}`)}</option>)}
          {!levels.includes(r.level as (typeof LEVELS)[number]) ? <option value={r.level}>{t(`level.${r.level}`)}</option> : null}
        </select>
        <Button size="sm" variant="ghost" className="pointer-coarse:min-h-11" aria-expanded={more} onClick={() => setMore(!more)}>{more ? t("hide") : t("whatSee")}</Button>
        </span>
        <Button size="sm" variant="ghost" className="order-2 -mr-2.5 text-ink-3 sm:order-none pointer-coarse:min-h-11" disabled={busy} onClick={onRemove}>{t("remove")}</Button>
      </div>
      {more ? (
        <fieldset className="flex flex-col gap-1.5 pb-2 pl-8.5">
          <legend className="sr-only">{t("canSee", { name: r.name })}</legend>
          <span className="text-xs text-ink-3">{t("summaryAlways")}</span>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            {PARTS.map((k) => (
              <label key={k} className="flex min-h-6 items-center gap-2 text-sm text-ink-2 pointer-coarse:min-h-11">
                <input type="checkbox" checked={r.scope[k]} disabled={busy} onChange={(e) => onScope(k, e.target.checked)} className="size-4 shrink-0 accent-(--color-accent)" />
                {t(`part.${k}`)}
              </label>
            ))}
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-ink-2">
              {t("endsOn")}
              <input type="date" aria-label={t("endDate", { name: r.name })} value={r.expiresOn ?? ""} min={today} onChange={(e) => onEnds(e.target.value)} className="h-7 rounded-sm border border-line-input bg-field px-1.5 text-sm text-ink num pointer-coarse:h-11" />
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

type Option = { kind: "user" | "team" | "teamspace" | "email"; /** For a typed address: the address. */ id: string; name: string; sub?: string; guest?: boolean; /** Can open the meeting already: emailed, not shared again. */ access?: boolean };

/** One field for people, groups, teamspaces and typed or pasted addresses. Picking someone shows their access, the email and the button. */
function SharePicker({ view, font, picker, targets, shared, access, busy, refuse, onSend }: { view: View; font: string; picker: Picker; targets: Targets; shared: ReadonlySet<string>; access: ReadonlySet<string>; busy: boolean; refuse: (m: string) => void; onSend: (picked: Option[], level: Access, mail: boolean) => Promise<boolean> }) {
  const t = useTranslations("meetings.share");
  const [q, setQ] = useState("");
  const [browse, setBrowse] = useState(false);
  const [sel, setSel] = useState<Option[]>([]);
  const [wanted, setWanted] = useState<Access>("view");
  /** Emailing is their choice once they touch the box; until then it follows who is picked. */
  const [mailPick, setMailPick] = useState<boolean | null>(null);
  const [pictures, setPictures] = useState<{ src: string; alt: string }[] | null>(null);
  useEffect(() => () => pictures?.forEach((p) => URL.revokeObjectURL(p.src)), [pictures]);

  const key = (o: Option) => `${o.kind}:${o.id}`;
  const on = new Set(sel.map(key));
  const n = (c: number) => t("members", { count: c, who: t("member", { count: c }) });
  const person = (p: Picker["people"][number]): Option => ({ kind: "user", id: p.id, name: p.name, guest: p.guest, access: access.has(p.id) });
  const sections: { title: string; items: Option[] }[] = [
    { title: t("people"), items: rankPeople(picker.people, q, (p) => [p.name, p.email]).map(person) },
    { title: t("groups"), items: rankPeople(targets.groups.filter((g) => !shared.has(g.id)), q, (g) => [g.name]).map((g) => ({ kind: "team", id: g.id, name: g.name, sub: n(g.members) })) },
    { title: t("teamspaces"), items: rankPeople(targets.teamspaces.filter((s) => !shared.has(s.id)), q, (s) => [s.name]).map((s) => ({ kind: "teamspace", id: s.id, name: s.name, sub: n(s.members) })) },
  ];
  const top = sections.flatMap((s) => s.items)[0];
  const toggle = (o: Option) => (setSel((c) => (c.some((x) => key(x) === key(o)) ? c.filter((x) => key(x) !== key(o)) : [...c, o])), setQ(""));
  /** Addresses as picks: someone in the organisation becomes that person, anyone else a new guest where guests are allowed. */
  const typed = (text: string): Option[] | null => {
    const out: Option[] = [];
    for (const raw of splitAddresses(text)) {
      const email = raw.toLowerCase();
      const p = picker.people.find((x) => x.email.toLowerCase() === email);
      if (!p && !picker.canShareWithClients) return refuse(t("cantAdd", { email: raw })), null;
      out.push(p ? person(p) : { kind: "email", id: email, name: email, guest: true });
    }
    return out;
  };
  const add = (text: string) => {
    const more = typed(text);
    if (!more) return;
    setSel((c) => [...c, ...more].filter((o, i, all) => all.findIndex((x) => key(x) === key(o)) === i));
    setQ("");
  };
  const all = (text: string) => splitAddresses(text).length > 0 && splitAddresses(text).every(isEmail);

  const canMail = Boolean(view.summary && view.bodyOpen) && sel.some((o) => o.kind === "user" || o.kind === "email");
  const mail = canMail && (mailPick ?? sel.some((o) => o.kind === "email" || o.access));
  const levels = LEVELS.filter((l) => !sel.some((o) => o.guest && !o.access) || RANK[l] <= RANK[picker.clientMaxLevel]);
  const level = levels.includes(wanted) ? wanted : levels.at(-1)!;
  const sharing = sel.some((o) => !o.access);
  const send = async () => {
    if (!sel.length || busy || (!sharing && !mail)) return;
    if (await onSend(sel, level, mail)) (setSel([]), setMailPick(null), setPictures(null), setBrowse(false));
  };
  const showMail = () => (pictures ? setPictures(null) : void notesPictures(view.id, font).then((ps) => setPictures(ps.map((p) => ({ src: URL.createObjectURL(p.blob), alt: p.alt }))), (e) => refuse(why(e, t("couldntEmail")))));

  return (
    <section aria-label={t("addLabel")} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1 rounded-sm border border-line-input bg-field px-1.5 py-1 focus-within:border-accent focus-within:outline-3 focus-within:outline-(--accent-ring)">
        {sel.map((o) => (
          <button key={key(o)} type="button" aria-label={t("deselect", { name: o.name })} onClick={() => toggle(o)} className="inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-active px-2 text-xs text-ink pointer-coarse:h-11 pointer-coarse:px-3">
            {o.kind === "team" ? <IconUsers size={12} /> : o.kind === "teamspace" ? <IconWorkspace size={12} /> : o.kind === "email" ? <IconMail size={12} /> : null}
            <span className="truncate">{o.name}</span>
          </button>
        ))}
        <input
          type="text"
          inputMode="email"
          autoComplete="off"
          aria-label={t("search")}
          placeholder={sel.length ? "" : t("add")}
          value={q}
          autoFocus
          onClick={() => setBrowse(true)}
          onChange={(e) => (/[,;\s]/.test(e.target.value) && all(e.target.value) ? add(e.target.value) : setQ(e.target.value))}
          onBlur={() => all(q) && add(q)}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !q) return setSel((c) => c.slice(0, -1));
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (all(q)) add(q);
            else if (!q.trim()) void send();
            else if (top) toggle(top);
          }}
          className="h-7 min-w-40 flex-1 bg-transparent px-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus-visible:outline-none pointer-coarse:h-9 pointer-coarse:text-base"
        />
      </div>
      {q.trim() || browse ? (
        <div className="flex max-h-56 flex-col overflow-y-auto rounded-sm p-0.5">
          {all(q) && !picker.people.some((p) => p.email.toLowerCase() === q.trim().toLowerCase()) ? (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(q)} className="flex min-h-8 items-center gap-2.5 rounded-sm px-2 text-left text-sm text-ink hover:bg-hover pointer-coarse:min-h-11">
              <span className="grid size-6 shrink-0 place-items-center text-ink-3"><IconMail size={16} /></span>
              <span className="min-w-0 flex-1 truncate">{q.trim()}</span>
              <span className="shrink-0 text-xs text-ink-3">{t("newGuest")}</span>
            </button>
          ) : null}
          {sections.map((sec) => (sec.items.length ? (
            <div key={sec.title} role="group" aria-label={sec.title}>
              <h4 className="px-2 pt-1.5 pb-0.5 text-xs text-ink-3">{sec.title}</h4>
              {sec.items.map((o) => (
                <label key={key(o)} className={cx("flex min-h-8 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink pointer-coarse:min-h-11", on.has(key(o)) ? "bg-active" : "hover:bg-hover")}>
                  <input type="checkbox" checked={on.has(key(o))} onChange={() => toggle(o)} className="size-4 shrink-0 accent-(--color-accent)" />
                  <span className="grid size-6 shrink-0 place-items-center text-ink-3" role="img" aria-label={t(`kind.${o.kind === "email" ? "user" : o.kind}`)}>
                    {o.kind === "user" ? <Avatar name={o.name} /> : o.kind === "team" ? <IconUsers size={16} /> : <IconWorkspace size={16} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{o.name}{o.sub ? <span className="ml-1.5 text-xs text-ink-3">{o.sub}</span> : null}</span>
                  {o.access ? <span className="shrink-0 text-xs text-ink-3">{t("hasAccess")}</span> : null}
                  {o.guest ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">{t("client")}</span> : null}
                </label>
              ))}
            </div>
          ) : null))}
          {sections.every((x) => !x.items.length) && !all(q) ? <p className="px-2 py-1.5 text-sm text-ink-3">{t("noMatch")}</p> : null}
        </div>
      ) : null}
      {sel.length ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {canMail ? (
            <label className="flex min-h-8 items-center gap-2 text-sm text-ink pointer-coarse:min-h-11">
              <input type="checkbox" checked={mail} onChange={(e) => setMailPick(e.target.checked)} className="size-4 accent-(--color-accent)" />
              {t("emailNotes")}
            </label>
          ) : null}
          {mail ? <Button size="sm" variant="ghost" aria-expanded={Boolean(pictures)} className="pointer-coarse:min-h-11" onClick={showMail}>{pictures ? t("hidePreview") : t("previewMail")}</Button> : null}
          <span className="ml-auto flex items-center gap-2">
            {sharing ? (
              <select aria-label={t("accessLevel")} title={sel.some((o) => o.guest) ? t("clientHint", { level: t(`level.${picker.clientMaxLevel}`) }) : undefined} value={level} onChange={(e) => setWanted(e.target.value as Access)} className="h-8 rounded-sm border border-line-input bg-field px-1.5 text-sm text-ink pointer-coarse:h-11">
                {levels.map((l) => <option key={l} value={l}>{t(`level.${l}`)}</option>)}
              </select>
            ) : null}
            <Button variant="primary" loading={busy} disabled={!sharing && !mail} className="pointer-coarse:min-h-11" onClick={() => void send()}>
              {sharing ? (mail ? t("shareAndEmail") : t("share")) : t("send")}
            </Button>
          </span>
        </div>
      ) : null}
      {mail && pictures ? (
        <div role="group" aria-label={t("mailLabel")} className="flex max-h-80 flex-col items-start overflow-y-auto rounded-sm border border-line bg-white p-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- pictures made in this browser */}
          {pictures.map((p) => <img key={p.src} src={p.src} alt={p.alt} width={480} className="h-auto w-full max-w-[480px]" />)}
        </div>
      ) : null}
    </section>
  );
}

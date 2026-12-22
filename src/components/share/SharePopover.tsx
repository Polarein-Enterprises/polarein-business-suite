"use client";

/*
 * 7.6 Share, like Notion's: invite people or a whole teamspace at a level, see who has access and from where
 * (teamspace, a parent page, or this page), change or remove direct shares, stop inheriting, copy the link,
 * and general access ("Only people invited" or "Anyone with the link" with an optional last day and Revoke).
 * Only Full access can change anything; others see the list read-only. Server side: src/server/share-actions.ts.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { ViewAsClient } from "./ViewAsClient";
import { ClientShellContext } from "@/components/shell/ClientContext";
import { useCallback, useEffect, useContext, useId, useMemo, useRef, useState, useTransition } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { pick, step, type Selection } from "@/components/meetings/start/select";
import { Button, IconButton } from "@/components/ui/Button";
import { IconShare, IconSliders } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { fieldClass, selectAutoClass } from "@/components/ui/Input";
import { canExpire, LEVELS, LINK_LEVELS, type Level, type LinkLevel } from "@/lib/access";
import { formatDate } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";
import { setShareSettings, transferOwnership, resolveRequest } from "@/server/access-actions";
import { rankPeople } from "@/lib/people-search";
import { explainAccess } from "@/server/access-summary-actions";
import { getShareState, getShareSummary, invite, setGeneral, setRestricted, setShare, type ShareEntry, type ShareState } from "@/server/share-actions";

/** Opens the page history panel from the Share popover (PageMenu listens). */
export const OPEN_HISTORY_EVENT = "pbs:open-history";
/** Opens the Share popover from elsewhere on the page (the public-link banner's "Manage"). */
export const OPEN_SHARE_EVENT = "pbs:open-share";

// fieldClass without its w-full, so selects size to their text.
const selectClass = selectAutoClass;
/** Roles in the picker, highest first; Full access only for people who have it themselves (or already hold it). */
const rolesFor = (state: ShareState, current?: Level): Level[] => (LEVELS.filter((l) => l !== "full" || state.isFull || current === "full") as Level[]).reverse();
/** `t` is useTranslations("share.popover"). */
function fromLabel(e: ShareEntry, t: (key: "from" | "teamspace" | "owner", values?: { title: string }) => string) {
  if (e.from.kind === "inherited") return t("from", { title: e.from.title });
  return e.from.kind === "teamspace" ? t("teamspace") : e.from.kind === "owner" ? t("owner") : "";
}

type Opt = { kind: "user" | "teamspace" | "team"; id: string; name: string; sub: string; guest?: boolean; client?: boolean };

function Invite({ state, run }: { state: ShareState; run: (f: () => Promise<{ ok: boolean; error?: string }>) => void }) {
  const t = useTranslations("share.invite");
  const ts = useTranslations("share");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Selection>({ ids: new Set(), anchor: null });
  const [focus, setFocus] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>("edit");
  const [endsOn, setEndsOn] = useState("");
  const [notify, setNotify] = useState(true);
  const [message, setMessage] = useState("");
  const [subpages, setSubpages] = useState(false);
  const [actions, setActions] = useState<("comment" | "approve" | "forms")[]>(["comment"]);
  const uid = useId();
  const input = useRef<HTMLInputElement>(null);
  const opts = useMemo<Opt[]>(
    () => [
      ...state.people.map((p) => ({ kind: "user" as const, id: p.id, name: p.name, sub: [p.company, p.email].filter(Boolean).join(" · "), guest: p.guest, client: p.guest })),
      ...state.teams.map((team) => ({ kind: "team" as const, id: team.id, name: team.name, sub: t("teamSize", { count: team.members }), client: team.clients })),
    ],
    [state.people, state.teams, t],
  );
  const byId = useMemo(() => new Map(opts.map((o) => [o.id, o])), [opts]);
  // Who already has access, and how: shown in the list but not selectable.
  const has = useMemo(() => new Map(state.entries.filter((e) => e.kind === "user" || e.kind === "teamspace" || e.kind === "team" || e.kind === "owner").map((e) => [e.id, e.kind === "owner" ? ts("popover.owner") : ts(`role.${e.level}`)])), [state.entries, ts]);
  const shown = useMemo(() => {
    return rankPeople(opts, q, (o) => [o.name, o.sub]);
  }, [opts, q]);
  const order = useMemo(() => shown.filter((o) => !has.has(o.id)).map((o) => o.id), [shown, has]);
  const chips = [...sel.ids].map((id) => byId.get(id)).filter((o): o is Opt => Boolean(o));
  const toggle = (id: string, range = false) => {
    setFocus(id);
    setSel((c) => pick(order, c, id, { toggle: true, range }));
    setQ("");
    input.current?.focus();
  };
  useEffect(() => {
    if (open && focus) document.getElementById(`${uid}-${focus}`)?.scrollIntoView({ block: "nearest" });
  }, [open, focus, uid]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setFocus(step(order, focus, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      if (open && focus) (e.preventDefault(), toggle(focus, e.shiftKey));
    } else if (e.key === "Escape") {
      if (open) (e.preventDefault(), e.stopPropagation(), setOpen(false));
    } else if (e.key === "Backspace" && !q && sel.ids.size) {
      const last = chips.at(-1);
      if (last) setSel((c) => ({ ...c, ids: new Set([...c.ids].filter((x) => x !== last.id)) }));
    }
  };
  const invited = Boolean(sel.ids.size);
  const hasClient = chips.some((c) => c.client);
  // A client never gets more than Commenter (the server refuses anything else).
  const roles = rolesFor(state).filter((l) => !hasClient || l === "comment" || l === "view");
  const lv: Level = roles.includes(level) ? level : (roles[0] ?? level);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1" onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setOpen(false)}>
          <div className={cx(fieldClass, "border-line-input flex min-h-8 flex-wrap items-center gap-1 px-1.5 py-1")} onClick={() => (input.current?.focus(), setOpen(true))}>
            {chips.map((p) => (
              <span key={p.id} className="flex h-5 max-w-full items-center gap-1 rounded-xs bg-active px-1.5 text-sm font-medium text-ink">
                <span className="truncate">{p.name}</span>
                <button type="button" aria-label={t("remove", { name: p.name })} className="rounded-xs text-ink-3 hover:text-ink" onClick={(e) => (e.stopPropagation(), setSel((c) => ({ ...c, ids: new Set([...c.ids].filter((x) => x !== p.id)) })))}>
                  ×
                </button>
              </span>
            ))}
            <input
              ref={input}
              role="combobox"
              aria-expanded={open}
              aria-controls={`${uid}-list`}
              aria-activedescendant={open && focus ? `${uid}-${focus}` : undefined}
              aria-autocomplete="list"
              value={q}
              onChange={(e) => (setQ(e.target.value), setOpen(true), setFocus(null))}
              onFocus={() => setOpen(true)}
              onKeyDown={onKey}
              placeholder={invited ? "" : t("addPeople")}
              aria-label={t("addPeople")}
              className="w-16 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-3"
            />
          </div>
          {open ? (
            <ul
              id={`${uid}-list`}
              role="listbox"
              aria-multiselectable="true"
              aria-label={t("members")}
              onMouseDown={(e) => e.preventDefault()}
              className="absolute inset-x-0 top-full z-10 mt-1 flex max-h-60 flex-col overflow-y-auto rounded-md border border-line bg-overlay p-1 shadow-md"
            >
              {(["user", "team", "teamspace"] as const).map((kind) => {
                const rows = shown.filter((o) => o.kind === kind);
                return rows.length ? (
                  <li key={kind} role="presentation" className="flex flex-col">
                    <span className="px-2 pt-1 pb-0.5 text-xs font-medium text-ink-3">{t(`group.${kind}`)}</span>
                    <ul role="group" className="flex flex-col">
                      {rows.map((o) => {
                        const access = has.get(o.id);
                        const on = sel.ids.has(o.id);
                        return (
                          <li
                            key={o.id}
                            id={`${uid}-${o.id}`}
                            role="option"
                            aria-selected={on}
                            aria-disabled={Boolean(access)}
                            onClick={(e) => (access ? undefined : e.metaKey || e.ctrlKey || e.shiftKey ? toggle(o.id, e.shiftKey) : toggle(o.id))}
                            className={cx("flex min-h-8 items-center gap-2 rounded-sm px-2 py-1 text-sm select-none pointer-coarse:min-h-11", access ? "cursor-default opacity-60" : "cursor-pointer", on ? "bg-active" : !access && "hover:bg-hover", focus === o.id && "shadow-[inset_0_0_0_1px_var(--accent-mark)]")}
                          >
                            <Avatar name={o.name} />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate text-ink">{o.name}</span>
                              <span className="truncate text-xs text-ink-3">{o.sub}</span>
                            </span>
                            {o.guest ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">{t("guest")}</span> : o.client ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">{t("clients")}</span> : null}
                            {access ? <span className="shrink-0 text-xs text-ink-3">{t("hasAccess", { access })}</span> : on ? <span aria-hidden className="shrink-0 text-xs text-accent-text">✓</span> : null}
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ) : null;
              })}
              {!shown.length ? <li className="px-2 py-1.5 text-sm text-ink-3">{t("noMatch")}</li> : null}
            </ul>
          ) : null}
        </div>
        <select aria-label={t("role")} className={cx(selectClass, "h-8 w-auto")} value={lv} onChange={(e) => (setLevel(e.target.value as Level), canExpire(e.target.value as Level) || setEndsOn(""))}>
          {roles.map((l) => (
            <option key={l} value={l}>
              {ts(`role.${l}`)}
            </option>
          ))}
        </select>
      </div>
      {invited ? (
        <div className="flex flex-col gap-2 rounded-sm bg-surface-sunken p-2">
          {canExpire(lv) ? (
            <label className="flex items-center gap-2 text-sm text-ink-2">
              {t("ends")}
              <input type="date" aria-label={t("endsOn")} min={new Date().toISOString().slice(0, 10)} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} className={cx(fieldClass, "border-line-input h-7 w-auto px-1.5 text-sm dark:[color-scheme:dark]")} />
            </label>
          ) : null}
          {hasClient ? (
            <div role="group" aria-label={t("clientActions")} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
              {(["comment", "approve", "forms"] as const).map((a) => (
                <label key={a} className="flex min-h-6 items-center gap-1.5 pointer-coarse:min-h-11">
                  <input type="checkbox" className="accent-accent" checked={actions.includes(a)} onChange={(e) => setActions((c) => (e.target.checked ? [...c, a] : c.filter((x) => x !== a)))} />
                  {ts(`clientAction.${a}`)}
                </label>
              ))}
              {state.subpages > 0 ? (
                <label className="flex min-h-6 items-center gap-1.5 pointer-coarse:min-h-11">
                  <input type="checkbox" className="accent-accent" checked={subpages} onChange={(e) => setSubpages(e.target.checked)} />
                  {t("subpages", { count: state.subpages })}
                </label>
              ) : null}
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" className="accent-accent" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            {t("notify")}
          </label>
          {notify ? <textarea aria-label={t("message")} rows={2} maxLength={2000} placeholder={t("messagePlaceholder")} value={message} onChange={(e) => setMessage(e.target.value)} className={cx(fieldClass, "border-line-input h-auto min-h-14 px-2 py-1.5 text-sm")} /> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSel({ ids: new Set(), anchor: null })}>
              {ts("popover.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() =>
                run(async () => {
                  const r = await invite(state.pageId, { principals: chips.map(({ kind, id }) => ({ kind, id })), level: lv, expiresOn: endsOn || null, notify: notify ? { message } : null, ...(hasClient ? { includeSubpages: subpages, clientActions: actions } : {}) });
                  if (r.ok) (setSel({ ids: new Set(), anchor: null }), setEndsOn(""), setMessage(""), setSubpages(false));
                  return r;
                })
              }
            >
              {notify ? t("send") : t("share")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

type Run = (f: () => Promise<{ ok: boolean; error?: string }>) => void;

/** Restricted / Anyone in the workspace / Anyone with the link, each with its own role. They are one choice. */
function GeneralAccess({ state, run }: { state: ShareState; run: Run }) {
  const t = useTranslations("share.general");
  const ts = useTranslations("share");
  const link = state.link;
  const ws = state.workspace;
  const mode = link ? "link" : ws ? "workspace" : "restricted";
  const level: LinkLevel = (link?.level ?? ws?.level ?? "view") as LinkLevel;
  const inheritedWs = Boolean(ws && ws.from);
  const [copied, setCopied] = useState(false);
  const url = link && typeof window !== "undefined" ? `${window.location.origin}/s/${link.token}` : "";
  const today = new Date().toISOString().slice(0, 10);
  const pick = (m: string, lv: LinkLevel, expiresOn: string | null = null) =>
    run(() => setGeneral(state.pageId, m === "restricted" ? { mode: "restricted" } : m === "workspace" ? { mode: "workspace", level: lv } : { mode: "link", level: lv, expiresOn }));
  const disabled = !state.canManage || inheritedWs;
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-xs font-medium text-ink-3">{t("title")}</h3>
      <div className="flex items-center gap-2">
        <select aria-label={t("title")} disabled={disabled} className={cx(selectClass, "min-w-0 flex-1")} value={mode} onChange={(e) => pick(e.target.value, level, null)}>
          <option value="restricted">{t("restricted")}</option>
          <option value="workspace">{t("workspace")}</option>
          {/* 7.6 AC-12: tables and rows get no public link (one made earlier can still be turned off). */}
          {link || (state.kind !== "database" && !state.isRow) ? <option value="link">{t("link")}</option> : null}
        </select>
        {mode !== "restricted" ? (
          <select aria-label={t("role")} disabled={disabled} className={cx(selectClass, "w-auto")} value={level} onChange={(e) => pick(mode, e.target.value as LinkLevel, link?.expiresAt?.slice(0, 10) ?? null)}>
            {[...LINK_LEVELS].reverse().map((l) => (
              <option key={l} value={l}>
                {ts(`role.${l}`)}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <p className="text-xs text-ink-3">{inheritedWs ? t("inherited", { title: ws!.from! }) : t(`who.${mode}`)}</p>
      {link ? (
        <>
          <div className="flex items-center gap-2">
            <input readOnly aria-label={t("publicLink")} value={url} className={cx(fieldClass, "border-line-input h-7 flex-1 px-2 text-xs text-ink-2")} onFocus={(e) => e.target.select()} />
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                await navigator.clipboard.writeText(url);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? t("copied") : t("copyPublic")}
            </Button>
          </div>
          {state.canManage ? (
            <div className="flex items-center gap-2 text-sm">
              <label className="flex items-center gap-2 text-ink-2">
                {t("linkEnds")}
                <input type="date" min={today} value={link.expiresAt?.slice(0, 10) ?? ""} onChange={(e) => pick("link", link.level, e.target.value || null)} className={cx(fieldClass, "border-line-input h-7 w-auto px-1.5 text-sm dark:[color-scheme:dark]")} />
              </label>
              {link.expiresAt ? (
                <button type="button" className="rounded-xs px-1 text-ink-3 transition-colors hover:bg-hover hover:text-ink" onClick={() => pick("link", link.level, null)}>
                  {t("never")}
                </button>
              ) : (
                <span className="text-ink-3">{t("never")}</span>
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** Owner row: Transfer ownership (confirm first). */
function TransferOwner({ state, run }: { state: ShareState; run: Run }) {
  const t = useTranslations("share.transfer");
  const tp = useTranslations("share.popover");
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const owner = state.entries.find((e) => e.kind === "owner");
  const target = state.people.find((p) => p.id === to);
  if (!state.canTransfer) return null;
  if (!open)
    return (
      <button type="button" className="shrink-0 rounded-xs px-1 text-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink max-[767px]:min-h-11" onClick={() => setOpen(true)}>
        {t("title")}
      </button>
    );
  return (
    <div role="group" aria-label={t("title")} className="mt-1 flex basis-full flex-col gap-2 rounded-sm border border-line p-2">
      <select aria-label={t("newOwner")} className={cx(selectClass, "w-full")} value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">{t("pick")}</option>
        {state.people.filter((p) => !p.guest && p.id !== owner?.id).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {target ? <p className="text-xs text-ink-2">{t("warning", { name: target.name, title: state.title, owner: owner?.name ?? t("currentOwner") })}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          {tp("cancel")}
        </Button>
        <Button variant="danger" size="sm" disabled={!target} onClick={() => run(() => transferOwnership(state.pageId, to))}>
          {t("title")}
        </Button>
      </div>
    </div>
  );
}

function Settings({ state, run, back }: { state: ShareState; run: Run; back: () => void }) {
  const s = state.settings;
  const t = useTranslations("share.settings");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <button type="button" aria-label={t("back")} className="rounded-xs px-1 text-ink-3 hover:bg-hover hover:text-ink" onClick={back}>
          ←
        </button>
        <h2 className="text-base font-semibold">{t("title")}</h2>
      </div>
      <label className="flex items-start gap-2 text-sm text-ink-2">
        <input type="checkbox" className="mt-0.5 accent-accent" disabled={!state.isFull} checked={s.editorsCanShare} onChange={(e) => run(() => setShareSettings(state.pageId, { editorsCanShare: e.target.checked }))} />
        <span>
          {t("editorsCanShare")}
          <span className="block text-xs text-ink-3">{state.isFull ? t("editorsOff") : t("fullOnly")}</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-ink-2">
        <input type="checkbox" className="mt-0.5 accent-accent" checked={s.viewersCanDownload} onChange={(e) => run(() => setShareSettings(state.pageId, { viewersCanDownload: e.target.checked }))} />
        <span>
          {t("viewersDownload")}
          <span className="block text-xs text-ink-3">{t("viewersDownloadOff")}</span>
        </span>
      </label>
    </div>
  );
}

function Requests({ state, run }: { state: ShareState; run: Run }) {
  const t = useTranslations("share.requests");
  const ts = useTranslations("share");
  if (!state.requests.length) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-ink-3">{t("title")}</h3>
      <ul className="flex flex-col gap-1">
        {state.requests.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-sm bg-surface-sunken px-2 py-1.5">
            <span className="truncate text-sm text-ink">
              {r.name} <span className="text-xs text-ink-3">{r.email}</span>
            </span>
            {r.message ? <span className="line-clamp-2 border-l-2 border-line-strong pl-2 text-xs text-ink-2">{r.message}</span> : null}
            <span className="flex flex-wrap gap-1.5">
              {(["view", "comment", "edit"] as const).map((l) => (
                <Button key={l} variant="secondary" size="sm" onClick={() => run(() => resolveRequest(r.id, l))}>
                  {ts(`role.${l}`)}
                </Button>
              ))}
              <Button variant="ghost" size="sm" onClick={() => run(() => resolveRequest(r.id, null))}>
                {t("deny")}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Person({ e, state, run }: { e: ShareEntry; state: ShareState; run: Run }) {
  const [ending, setEnding] = useState(false);
  const t = useTranslations("share.person");
  const ts = useTranslations("share");
  const tp = useTranslations("share.popover");
  const loc = useUserLocale();
  const editable = state.canManage && (e.kind === "user" || e.kind === "teamspace" || e.kind === "team") && !(e.level === "full" && !state.isFull);
  const today = new Date().toISOString().slice(0, 10);
  // A guest (or a clients team) never gets more than Commenter, as in the invite form.
  const isClient = e.kind === "user" ? Boolean(state.people.find((p) => p.id === e.id)?.guest) : e.kind === "team" && Boolean(state.teams.find((t) => t.id === e.id)?.clients);
  const direct = Boolean(e.shareId && e.from.kind === "direct");
  const [why, setWhy] = useState<string | null>(null);
  const [whyOff, setWhyOff] = useState(false);
  // "Why can they see this?": for people who can manage access; the server refuses anyone else and then nothing shows.
  const askWhy = async () => {
    const r = await explainAccess(state.pageId, e.id);
    if (r.ok) setWhy(r.data);
    else setWhyOff(true);
  };
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-sm px-2 py-1.5 transition-colors hover:bg-hover">
      <div className="flex min-w-0 flex-1 flex-col max-[767px]:basis-full">
        <span className="truncate text-sm text-ink">{e.name}</span>
        <span className="truncate text-xs text-ink-3 max-[767px]:whitespace-normal">{[fromLabel(e, tp), e.sub, e.expiresAt ? t("ends", { date: formatDate(e.expiresAt, loc, new Intl.DateTimeFormat().resolvedOptions()) }) : ""].filter(Boolean).join(" · ")}</span>
      </div>
      {e.kind === "user" && (state.isFull || state.isOwner) && !whyOff ? (
        <button type="button" title={t("why")} aria-label={t("whyName", { name: e.name })} className="grid size-6 shrink-0 place-items-center rounded-xs text-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink pointer-coarse:size-11" onClick={() => (why ? setWhy(null) : void askWhy())}>
          ?
        </button>
      ) : null}
      {why ? <p className="basis-full text-xs text-ink-2">{why}</p> : null}
      {editable && direct && isClient ? (
        <div role="group" aria-label={t("canDo", { name: e.name })} className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
          {(["comment", "approve", "forms"] as const).map((a) => (
            <label key={a} className="flex min-h-6 items-center gap-1.5 pointer-coarse:min-h-11">
              <input type="checkbox" className="accent-accent" checked={e.clientActions.includes(a)} onChange={(ev) => run(() => setShare(state.pageId, e.shareId!, e.level, undefined, ev.target.checked ? [...e.clientActions, a] : e.clientActions.filter((x) => x !== a)))} />
              {ts(`clientAction.${a}`)}
            </label>
          ))}
        </div>
      ) : null}
      {editable && direct && canExpire(e.level) && !e.expiresAt && !ending ? (
        <button type="button" className="shrink-0 rounded-xs px-1 text-xs text-ink-3 hover:bg-hover hover:text-ink max-[767px]:min-h-11" onClick={() => setEnding(true)}>
          {t("setEnd")}
        </button>
      ) : null}
      {editable && direct && canExpire(e.level) && (e.expiresAt || ending) ? (
        <input
          type="date"
          aria-label={t("endsFor", { name: e.name })}
          min={today}
          value={e.expiresAt?.slice(0, 10) ?? ""}
          onChange={(ev) => (setEnding(false), run(() => setShare(state.pageId, e.shareId!, e.level, ev.target.value || null)))}
          className={cx(fieldClass, "border-line-input h-7 w-auto px-1 text-xs dark:[color-scheme:dark]")}
        />
      ) : null}
      {e.kind === "owner" ? (
        <>
          <span className="shrink-0 text-sm text-ink-2">{t("owner")}</span>
          <TransferOwner state={state} run={run} />
        </>
      ) : editable ? (
        <select
          aria-label={t("accessFor", { name: e.name })}
          className={cx(selectClass, "w-auto")}
          value={e.level}
          onChange={(ev) => {
            const v = ev.target.value;
            if (v === "remove") run(() => setShare(state.pageId, e.shareId!, null));
            else if (e.shareId && e.from.kind === "direct") run(() => setShare(state.pageId, e.shareId!, v as Level));
            else run(() => invite(state.pageId, { principals: [{ kind: e.kind as "user" | "teamspace" | "team", id: e.id }], level: v as Level }));
          }}
        >
          {rolesFor(state, e.level).filter((l) => !isClient || l === "comment" || l === "view").map((l) => (
            <option key={l} value={l}>
              {ts(`role.${l}`)}
            </option>
          ))}
          {e.shareId && e.from.kind === "direct" ? <option value="remove">{t("remove")}</option> : null}
        </select>
      ) : (
        <span className="shrink-0 text-sm text-ink-2" title={tp(`desc.${e.level}`)}>
          {e.kind === "teamspace-role" ? t("byRole") : ts(`role.${e.level}`)}
        </span>
      )}
    </li>
  );
}

function SharePanel({ pageId }: { pageId: string }) {
  const router = useRouter();
  const t = useTranslations("share.popover");
  const ts = useTranslations("share");
  const [state, setState] = useState<ShareState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState<"share" | "settings">("share");
  const [pending, start] = useTransition();
  const load = useCallback(async () => {
    const r = await getShareState(pageId);
    if (r.ok) setState(r.data);
    else setError(r.error);
  }, [pageId]);
  useEffect(() => void load(), [load]);
  const run: Run = (f) =>
    start(async () => {
      setError(null);
      const r = await f();
      if (!r.ok) setError(r.error ?? t("failed"));
      await load();
      router.refresh();
    });
  if (!state) return <p className="p-1 text-sm text-ink-3">{error ?? t("loading")}</p>;
  if (view === "settings") return <Settings state={state} run={run} back={() => setView("share")} />;
  const canRestrict = state.canManage && !state.isRow && (state.hasParent || state.teamspaceId);
  return (
    <div className={cx("flex flex-col gap-3", pending && "opacity-70")} aria-busy={pending}>
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{t("title", { title: state.title })}</h2>
        {state.canManage ? (
          <button type="button" aria-label={t("settings")} title={t("settings")} className="grid size-7 max-[767px]:size-11 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink" onClick={() => setView("settings")}>
            <IconSliders size={16} />
          </button>
        ) : null}
      </div>
      {state.canManage ? <Invite state={state} run={run} /> : <p className="text-sm text-ink-3">{t("readOnly", { role: ts(`role.${state.myLevel}`).toLowerCase() })}</p>}
      {state.isRow ? <p className="text-xs text-ink-3">{t("rowFollows")}</p> : null}
      <Requests state={state} run={run} />
      <section className="flex flex-col gap-1">
        <h3 className="text-xs font-medium text-ink-3">{t("peopleWithAccess")}</h3>
        <ul className="-mx-2 flex max-h-64 flex-col overflow-y-auto">
          {state.entries.map((e) => (
            <Person key={e.key} e={e} state={state} run={run} />
          ))}
        </ul>
        {state.cut ? <p className="text-xs text-ink-3">{t("cut")}</p> : null}
        {canRestrict ? (
          <label className="flex items-start gap-2 pt-1 text-sm text-ink-2">
            <input type="checkbox" className="mt-0.5 accent-accent" checked={state.restricted} onChange={(e) => run(() => setRestricted(state.pageId, e.target.checked))} />
            <span>
              {t("stopInheriting")}
              <span className="block text-xs text-ink-3">{t("stopInheritingHint")}</span>
            </span>
          </label>
        ) : null}
      </section>
      <GeneralAccess state={state} run={run} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-3">
        <Button
          variant="secondary"
          size="sm"
          className="max-[767px]:h-11"
          onClick={async () => {
            await navigator.clipboard.writeText(`${window.location.origin}/p/${state.pageId}`);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? t("copied") : t("copyLink")}
        </Button>
        {state.isFull && state.kind === "page" && !state.isRow ? <ViewAsClient pageId={state.pageId} /> : null}
        {state.canHistory && state.kind === "page" ? (
          <button type="button" className="rounded-xs px-1 text-sm text-ink-2 hover:bg-hover hover:text-ink" onClick={() => window.dispatchEvent(new Event(OPEN_HISTORY_EVENT))}>
            {t("history")}
          </button>
        ) : null}
        {error ? (
          <span role="alert" className="text-sm text-danger-ink">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}

type Summary = { people: number; general: "restricted" | "workspace" | "link"; link: LinkLevel | null };

/** `compact`: icon only at 44px, for the phone top bar; the summary stays in the accessible name. */
export function ShareButton({ pageId, compact }: { pageId: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [sum, setSum] = useState<Summary | null>(null);
  const t = useTranslations("share.button");
  const tg = useTranslations("share.general");
  const load = useCallback(() => void getShareSummary(pageId).then((r) => r.ok && r.data && setSum(r.data)), [pageId]);
  useEffect(() => load(), [load]);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_SHARE_EVENT, show);
    return () => window.removeEventListener(OPEN_SHARE_EVENT, show);
  }, []);
  // The summary: a globe when anyone with the link can open it, people in the workspace, or a lock; and how many people are listed.
  const where = sum?.general === "link" ? tg("link") : sum?.general === "workspace" ? tg("workspace") : tg("restricted");
  const client = useContext(ClientShellContext); // a client is never told how many people have access
  const who = sum && !client ? t("who", { count: sum.people }) : "";
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), o || (load(), window.dispatchEvent(new Event("pbs:audience-changed"))))}>
      <RP.Trigger asChild>
        {compact ? (
          <IconButton noTooltip label={sum ? t("shareSummary", { where, who }).trim() : t("share")} icon={<IconShare size={20} />} className="size-11" />
        ) : (
          <Button variant="ghost" size="sm" title={sum ? [where, who].filter(Boolean).join(" · ") : undefined} aria-label={sum ? t("shareSummary", { where, who }).trim() : t("share")}>
            {sum ? <span aria-hidden>{sum.general === "link" ? "🌐" : sum.general === "workspace" ? "🏢" : "🔒"}</span> : null}
            {t("share")}
            {sum && !client && sum.people > 1 ? <span className="num rounded-full bg-surface-sunken px-1.5 text-xs text-ink-2">{sum.people}</span> : null}
          </Button>
        )}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content onEscapeKeyDown={(e) => document.querySelector("[role=combobox][aria-expanded=true]") && e.preventDefault()} align="end" sideOffset={6} collisionPadding={12} className="pop-in z-50 w-[440px] max-w-[calc(100vw-24px)] rounded-md bg-overlay p-4">
          {open ? <SharePanel pageId={pageId} /> : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** 7.6.12: pages anyone with the link can open say so at the top, for members, with a way to manage it. */
export function PublicBanner({ level }: { level: LinkLevel | null }) {
  const t = useTranslations("share.banner");
  if (!level) return null;
  return (
    <div role="note" className="flex items-center gap-3 rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">
      <span className="min-w-0 flex-1">{t("text", { level })}</span>
      <button type="button" className="shrink-0 rounded-xs font-medium hover:underline" onClick={() => window.dispatchEvent(new Event(OPEN_SHARE_EVENT))}>
        {t("manage")}
      </button>
    </div>
  );
}

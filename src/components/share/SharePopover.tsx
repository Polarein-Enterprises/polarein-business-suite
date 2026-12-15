"use client";

/*
 * 7.6 Share, like Notion's: invite people or a whole teamspace at a level, see who has access and from where
 * (teamspace, a parent page, or this page), change or remove direct shares, stop inheriting, copy the link,
 * and general access ("Only people invited" or "Anyone with the link" with an optional last day and Revoke).
 * Only Full access can change anything; others see the list read-only. Server side: src/server/share-actions.ts.
 */
import { useRouter } from "next/navigation";
import { Popover as RP } from "radix-ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { Avatar } from "@/components/settings/org/TeamChip";
import { pick, step, type Selection } from "@/components/meetings/start/select";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { LEVEL_LABEL, LEVELS, type Level } from "@/lib/access";
import { getShareState, invite, setGeneralAccess, setRestricted, setShare, type ShareEntry, type ShareState } from "@/server/share-actions";

/** Opens the Share popover from elsewhere on the page (the public-link banner's "Manage"). */
export const OPEN_SHARE_EVENT = "pbs:open-share";

// fieldClass without its w-full, so selects size to their text.
const selectClass = cx(fieldClass.replace("w-full ", ""), "border-line-input h-7 shrink-0 px-1.5 text-sm");
const DESC: Record<Level, string> = { full: "Edit, comment and share", edit: "Edit and comment", comment: "Comment, not edit", view: "Read only" };

function fromLabel(e: ShareEntry) {
  if (e.from.kind === "inherited") return `From “${e.from.title}”`;
  return e.from.kind === "teamspace" ? "Teamspace" : e.from.kind === "owner" ? "Owner" : "";
}

type Opt = { kind: "user" | "teamspace"; id: string; name: string; sub: string; guest?: boolean };

/** Substring match ranks first; otherwise the needle's letters in order ("jsm" finds "John Smith"). */
function score(hay: string, needle: string) {
  const i = hay.indexOf(needle);
  if (i >= 0) return i === 0 ? 0 : 1;
  let at = 0;
  for (const c of needle) if ((at = hay.indexOf(c, at) + 1) === 0) return -1;
  return 2;
}

function Invite({ state, run }: { state: ShareState; run: (f: () => Promise<{ ok: boolean; error?: string }>) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Selection>({ ids: new Set(), anchor: null });
  const [focus, setFocus] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>("edit");
  const uid = useId();
  const input = useRef<HTMLInputElement>(null);
  const opts = useMemo<Opt[]>(
    () => [
      ...state.teamspaces.map((t) => ({ kind: "teamspace" as const, id: t.id, name: `${t.name} members`, sub: `Teamspace · ${t.members} people` })),
      ...state.people.map((p) => ({ kind: "user" as const, id: p.id, name: p.name, sub: p.email, guest: p.guest })),
    ],
    [state.people, state.teamspaces],
  );
  const byId = useMemo(() => new Map(opts.map((o) => [o.id, o])), [opts]);
  // Who already has access, and how: shown in the list but not selectable.
  const has = useMemo(() => new Map(state.entries.filter((e) => e.kind === "user" || e.kind === "teamspace" || e.kind === "owner").map((e) => [e.id, LEVEL_LABEL[e.level]])), [state.entries]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return opts;
    return opts
      .map((o) => ({ o, s: Math.min(...[o.name, o.sub].map((h) => score(h.toLowerCase(), n)).filter((x) => x >= 0), 9) }))
      .filter((x) => x.s < 9)
      .sort((a, b) => a.s - b.s)
      .map((x) => x.o);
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
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1" onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setOpen(false)}>
          <div className={cx(fieldClass, "border-line-input flex min-h-8 flex-wrap items-center gap-1 px-1.5 py-1")} onClick={() => (input.current?.focus(), setOpen(true))}>
            {chips.map((p) => (
              <span key={p.id} className="flex h-5 max-w-full items-center gap-1 rounded-xs bg-active px-1.5 text-sm font-medium text-ink">
                <span className="truncate">{p.name}</span>
                <button type="button" aria-label={`Remove ${p.name}`} className="rounded-xs text-ink-3 hover:text-ink" onClick={(e) => (e.stopPropagation(), setSel((c) => ({ ...c, ids: new Set([...c.ids].filter((x) => x !== p.id)) })))}>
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
              placeholder={invited ? "" : "Add people or a teamspace"}
              aria-label="Add people or a teamspace"
              className="w-16 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-3"
            />
          </div>
          {open ? (
            <ul
              id={`${uid}-list`}
              role="listbox"
              aria-multiselectable="true"
              aria-label="Workspace members"
              onMouseDown={(e) => e.preventDefault()}
              className="absolute inset-x-0 top-full z-10 mt-1 flex max-h-60 flex-col overflow-y-auto rounded-md border border-line bg-overlay p-1 shadow-md"
            >
              {(["user", "teamspace"] as const).map((kind) => {
                const rows = shown.filter((o) => o.kind === kind);
                return rows.length ? (
                  <li key={kind} role="presentation" className="flex flex-col">
                    <span className="px-2 pt-1 pb-0.5 text-xs font-medium text-ink-3">{kind === "user" ? "People" : "Teamspaces"}</span>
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
                            {o.guest ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">Guest</span> : null}
                            {access ? <span className="shrink-0 text-xs text-ink-3">Has access · {access}</span> : on ? <span aria-hidden className="shrink-0 text-xs text-accent">✓</span> : null}
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ) : null;
              })}
              {!shown.length ? <li className="px-2 py-1.5 text-sm text-ink-3">No one by that name.</li> : null}
            </ul>
          ) : null}
        </div>
        <select aria-label="Level for new people" className={cx(selectClass, "h-8 w-auto")} value={level} onChange={(e) => setLevel(e.target.value as Level)}>
          {[...LEVELS].reverse().map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          size="sm"
          className="h-8"
          disabled={!chips.length}
          onClick={() =>
            run(async () => {
              const r = await invite(state.pageId, { principals: chips.map(({ kind, id }) => ({ kind, id })), level });
              if (r.ok) setSel({ ids: new Set(), anchor: null });
              return r;
            })
          }
        >
          Invite
        </Button>
      </div>
    </div>
  );
}

function GeneralAccess({ state, run }: { state: ShareState; run: (f: () => Promise<{ ok: boolean; error?: string }>) => void }) {
  const link = state.link;
  const [copied, setCopied] = useState(false);
  const url = link && typeof window !== "undefined" ? `${window.location.origin}/s/${link.token}` : "";
  const today = new Date().toISOString().slice(0, 10);
  const save = (level: "view" | "comment", expiresOn: string | null) => run(() => setGeneralAccess(state.pageId, { level, expiresOn }));
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="text-xs font-medium text-ink-3">General access</h3>
      <div className="flex items-center gap-2">
        <select
          aria-label="General access"
          disabled={!state.canManage}
          className={cx(selectClass, "min-w-0 flex-1")}
          value={link ? "link" : "invited"}
          onChange={(e) => (e.target.value === "link" ? save("view", null) : run(() => setGeneralAccess(state.pageId, null)))}
        >
          <option value="invited">Only people invited</option>
          <option value="link">Anyone with the link</option>
        </select>
        {link ? (
          <select aria-label="What anyone with the link can do" disabled={!state.canManage} className={cx(selectClass, "w-auto")} value={link.level} onChange={(e) => save(e.target.value as "view" | "comment", link.expiresAt?.slice(0, 10) ?? null)}>
            <option value="view">Can view</option>
            <option value="comment">Can comment</option>
          </select>
        ) : null}
      </div>
      {link ? (
        <>
          <p className="text-xs text-ink-3">Anyone with the link can open this page without signing in. Search engines are told not to index it.</p>
          <div className="flex items-center gap-2">
            <input readOnly aria-label="Public link" value={url} className={cx(fieldClass, "border-line-input h-7 flex-1 px-2 text-xs text-ink-2")} onFocus={(e) => e.target.select()} />
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                await navigator.clipboard.writeText(url);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy public link"}
            </Button>
          </div>
          {state.canManage ? (
            <div className="flex items-center gap-2 text-sm">
              <label className="flex items-center gap-2 text-ink-2">
                Expires
                <input
                  type="date"
                  min={today}
                  value={link.expiresAt?.slice(0, 10) ?? ""}
                  onChange={(e) => save(link.level, e.target.value || null)}
                  className={cx(fieldClass, "border-line-input h-7 w-auto px-1.5 text-sm dark:[color-scheme:dark]")}
                />
              </label>
              {link.expiresAt ? (
                <button type="button" className="rounded-xs px-1 text-ink-3 transition-colors hover:bg-hover hover:text-ink" onClick={() => save(link.level, null)}>
                  Never
                </button>
              ) : (
                <span className="text-ink-3">Never</span>
              )}
              <Button variant="danger" size="sm" className="ml-auto" onClick={() => run(() => setGeneralAccess(state.pageId, null))}>
                Revoke link
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function SharePanel({ pageId }: { pageId: string }) {
  const router = useRouter();
  const [state, setState] = useState<ShareState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const load = useCallback(async () => {
    const r = await getShareState(pageId);
    if (r.ok) setState(r.data);
    else setError(r.error);
  }, [pageId]);
  useEffect(() => void load(), [load]);
  const run = (f: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      setError(null);
      const r = await f();
      if (!r.ok) setError(r.error ?? "That didn't work. Try again.");
      await load();
      router.refresh();
    });
  if (!state) return <p className="p-1 text-sm text-ink-3">{error ?? "Loading…"}</p>;
  const canRestrict = state.canManage && !state.isRow && (state.hasParent || state.teamspaceId);
  return (
    <div className={cx("flex flex-col gap-3", pending && "opacity-70")} aria-busy={pending}>
      <h2 className="text-base font-semibold">Share</h2>
      {state.canManage ? <Invite state={state} run={run} /> : <p className="text-sm text-ink-3">Only people with Full access can share this page. You have {LEVEL_LABEL[state.myLevel].toLowerCase()}.</p>}
      {state.isRow ? <p className="text-xs text-ink-3">A row follows its table&apos;s access. You can add people here, not take anyone away.</p> : null}
      <section className="flex flex-col gap-1">
        <h3 className="text-xs font-medium text-ink-3">People with access</h3>
        <ul className="-mx-2 flex max-h-64 flex-col overflow-y-auto">
          {state.entries.map((e) => (
            <li key={e.key} className="flex items-center gap-2 rounded-sm px-2 py-1.5 transition-colors hover:bg-hover">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-ink">{e.name}</span>
                <span className="truncate text-xs text-ink-3">{[fromLabel(e), e.sub].filter(Boolean).join(" · ")}</span>
              </div>
              {state.canManage && (e.kind === "user" || e.kind === "teamspace") ? (
                <select
                  aria-label={`Access for ${e.name}`}
                  className={cx(selectClass, "w-auto")}
                  value={e.level}
                  onChange={(ev) => {
                    const v = ev.target.value;
                    if (v === "remove") run(() => setShare(state.pageId, e.shareId!, null));
                    else if (e.shareId && e.from.kind === "direct") run(() => setShare(state.pageId, e.shareId!, v as Level));
                    else run(() => invite(state.pageId, { principals: [{ kind: e.kind as "user" | "teamspace", id: e.id }], level: v as Level }));
                  }}
                >
                  {[...LEVELS].reverse().map((l) => (
                    <option key={l} value={l}>
                      {LEVEL_LABEL[l]}
                    </option>
                  ))}
                  {e.shareId ? <option value="remove">Remove</option> : null}
                </select>
              ) : (
                <span className="shrink-0 text-sm text-ink-2" title={DESC[e.level]}>
                  {e.kind === "teamspace-role" ? "By role" : LEVEL_LABEL[e.level]}
                </span>
              )}
            </li>
          ))}
        </ul>
        {state.cut ? <p className="text-xs text-ink-3">This page stops inheriting: teamspace members and parent pages&apos; people don&apos;t get it unless listed here. Teamspace owners keep Full access.</p> : null}
        {canRestrict ? (
          <label className="flex items-start gap-2 pt-1 text-sm text-ink-2">
            <input type="checkbox" className="mt-0.5 accent-accent" checked={state.restricted} onChange={(e) => run(() => setRestricted(state.pageId, e.target.checked))} />
            <span>
              Stop inheriting access
              <span className="block text-xs text-ink-3">Only people listed on this page, and teamspace owners, can open it and its subpages.</span>
            </span>
          </label>
        ) : null}
      </section>
      <GeneralAccess state={state} run={run} />
      <div className="flex items-center gap-3 border-t border-line pt-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(`${window.location.origin}/p/${state.pageId}`);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
        {error ? (
          <span role="alert" className="text-sm text-danger-ink">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function ShareButton({ pageId }: { pageId: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_SHARE_EVENT, show);
    return () => window.removeEventListener(OPEN_SHARE_EVENT, show);
  }, []);
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger asChild>
        <Button variant="ghost" size="sm">
          Share
        </Button>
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
export function PublicBanner({ level }: { level: "view" | "comment" | null }) {
  if (!level) return null;
  return (
    <div role="note" className="flex items-center gap-3 rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">
      <span className="min-w-0 flex-1">Anyone with the link can {level === "comment" ? "view and comment on" : "view"} this page, including people outside the firm.</span>
      <button type="button" className="shrink-0 rounded-xs font-medium hover:underline" onClick={() => window.dispatchEvent(new Event(OPEN_SHARE_EVENT))}>
        Manage
      </button>
    </div>
  );
}

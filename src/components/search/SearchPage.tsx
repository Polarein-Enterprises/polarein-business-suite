"use client";
/*
 * 7.7 SN-1: the /search page. Type chips, teamspace, edited by, edited date and sort. The query and filters live in the URL, so a
 * result list can be shared and the Back button works. Snippets are plain React text.
 */
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { selectAutoClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconMeetings, IconPage, IconSearch, IconTable } from "@/components/ui/icons";
import { searchAll, searchFilterOptions, type SearchFilterOptions } from "@/server/search-actions";
import type { SearchItem, SearchResult } from "@/server/search/workspace-search";
import { RebuildPanel } from "./RebuildPanel";
import { Snippet } from "./Snippet";

const TYPES = [["page", "Pages"], ["row", "Rows"], ["meeting", "Meetings"], ["file", "Files"]] as const;
type T = (typeof TYPES)[number][0];
const WHEN = [["", "Any time"], ["1", "Past day"], ["7", "Past week"], ["30", "Past month"], ["365", "Past year"]] as const;
const sinceOf = (days: string) => (days ? new Date(Date.now() - Number(days) * 864e5).toISOString() : undefined);

function Icon({ it }: { it: SearchItem }) {
  if (it.iconEmoji) return <span aria-hidden>{it.iconEmoji}</span>;
  if (it.type === "row") return <IconTable size={16} />;
  if (it.type === "meeting") return <IconMeetings size={16} />;
  return <IconPage size={16} />;
}

function Row({ it }: { it: SearchItem }) {
  return (
    <li>
      <Link href={it.href} className="flex min-h-11 flex-col gap-0.5 rounded-md px-3 py-2.5 hover:bg-hover focus-visible:bg-hover">
        <span className="flex items-center gap-2 text-base font-medium text-ink">
          <span className="grid w-4 shrink-0 place-items-center text-ink-3"><Icon it={it} /></span>
          <span className="truncate">{it.title || "Untitled"}</span>
          <span className="ml-auto shrink-0 text-xs font-normal capitalize text-ink-3">{it.type}</span>
        </span>
        {it.snippet.text ? <span className="line-clamp-2 pl-6 text-sm text-ink-3"><Snippet s={it.snippet} /></span> : null}
        {it.editedAt ? <span className="num pl-6 text-xs text-ink-4">{new Date(it.editedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span> : null}
      </Link>
    </li>
  );
}

export function SearchPage() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const q = sp.get("q") ?? "";
  const types = (sp.get("type") ?? "").split(",").filter((t): t is T => TYPES.some(([v]) => v === t));
  const ts = sp.get("ts") ?? "";
  const by = sp.get("by") ?? "";
  const when = sp.get("when") ?? "";
  const sort = sp.get("sort") === "edited" ? "edited" : "relevance";

  const [text, setText] = useState(q);
  const [opts, setOpts] = useState<SearchFilterOptions | null>(null);
  const [res, setRes] = useState<SearchResult | null>(null);
  const [items, setItems] = useState<SearchItem[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const set = (patch: Record<string, string>) => {
    const n = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) (v ? n.set(k, v) : n.delete(k));
    router.replace(`${path}?${n.toString()}`, { scroll: false });
  };
  useEffect(() => void searchFilterOptions().then((r) => r.ok && setOpts(r.data)), []);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (text === q) return;
    const t = setTimeout(() => set({ q: text }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const filters = (cursor: string | null) => ({ types: types.length ? types : undefined, teamspaceId: ts || undefined, editedBy: by || undefined, editedFrom: sinceOf(when), sort, cursor });
  const key = [q, types.join(), ts, by, when, sort].join("|");
  useEffect(() => {
    const me = ++seq.current;
    if (!q.trim()) return (setRes(null), setItems([]), setError(""), undefined);
    setBusy(true);
    void searchAll(q, filters(null)).then((r) => {
      if (me !== seq.current) return;
      setBusy(false);
      if (r.ok) (setRes(r.data), setItems(r.data.items), setError(""));
      else (setError(r.error), setRes(null), setItems([]));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const more = async () => {
    if (!res?.nextCursor) return;
    const me = seq.current;
    setBusy(true);
    const r = await searchAll(q, filters(res.nextCursor));
    if (me !== seq.current) return;
    setBusy(false);
    if (r.ok) (setRes(r.data), setItems((x) => [...x, ...r.data.items]));
    else setError(r.error);
  };

  const toggle = (t: T) => set({ type: (types.includes(t) ? types.filter((x) => x !== t) : [...types, t]).join(",") });
  const filtered = types.length > 0 || ts || by || when;
  const sel = cx(selectAutoClass, "max-w-44");
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <h1 className="text-title font-semibold">Search</h1>
      <form role="search" onSubmit={(e) => (e.preventDefault(), set({ q: text }))} className="flex h-11 items-center gap-3 rounded-md border border-line-input bg-surface px-3 focus-within:border-accent">
        <IconSearch size={18} className="shrink-0 text-ink-3" />
        <input autoFocus type="search" aria-label="Search" placeholder="Search pages, rows, meetings and files" value={text} onChange={(e) => setText(e.target.value)} className="h-full min-w-0 flex-1 bg-transparent text-md text-ink outline-none placeholder:text-ink-4" />
      </form>
      <div className="flex flex-wrap items-center gap-2">
        {TYPES.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={types.includes(v)} onClick={() => toggle(v)} className={cx("h-8 rounded-full border px-3 text-sm pointer-coarse:h-11", types.includes(v) ? "border-accent bg-accent-soft text-accent-text" : "border-line text-ink-2 hover:bg-hover")}>{label}</button>
        ))}
        <select aria-label="Teamspace" value={ts} onChange={(e) => set({ ts: e.target.value })} className={sel}>
          <option value="">Any teamspace</option>
          {opts?.teamspaces.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {opts?.people.length ? (
          <select aria-label="Edited by" value={by} onChange={(e) => set({ by: e.target.value })} className={sel}>
            <option value="">Anyone</option>
            {opts.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        ) : null}
        <select aria-label="Edited" value={when} onChange={(e) => set({ when: e.target.value })} className={sel}>
          {WHEN.map(([v, l]) => <option key={v} value={v}>{v ? `Edited: ${l.toLowerCase()}` : "Any edit date"}</option>)}
        </select>
        <select aria-label="Sort" value={sort} onChange={(e) => set({ sort: e.target.value === "edited" ? "edited" : "" })} className={sel}>
          <option value="relevance">Best match</option>
          <option value="edited">Recently edited</option>
        </select>
        {filtered ? <Button variant="ghost" size="sm" onClick={() => set({ type: "", ts: "", by: "", when: "" })} className="pointer-coarse:h-11">Clear</Button> : null}
      </div>

      <div aria-live="polite" className="flex flex-col gap-1">
        {!q.trim() ? (
          <p className="py-8 text-center text-base text-ink-3">Type to search.</p>
        ) : error ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center text-base text-ink-3">
            {error}
            <Button size="sm" onClick={() => set({ q: q + " " })}>Try again</Button>
          </div>
        ) : busy && !items.length ? (
          <p className="py-8 text-center text-base text-ink-3">Searching…</p>
        ) : res && !items.length && !res.similar.length ? (
          <p className="py-8 text-center text-base text-ink-3">{filtered ? "Nothing matches these filters." : "Nothing found."}</p>
        ) : (
          <>
            <ul className="flex flex-col">{items.map((it) => <Row key={it.type + it.id} it={it} />)}</ul>
            {res?.similar.length ? (
              <>
                <h2 className="px-3 pt-4 text-xs font-medium text-ink-3">Similar spelling</h2>
                <ul className="flex flex-col">{res.similar.map((it) => <Row key={"s" + it.type + it.id} it={it} />)}</ul>
              </>
            ) : null}
            {res?.nextCursor ? <Button onClick={() => void more()} loading={busy} className="mt-3 self-center pointer-coarse:h-11">Show more</Button> : null}
          </>
        )}
      </div>
      {opts?.admin ? <RebuildPanel /> : null}
    </div>
  );
}

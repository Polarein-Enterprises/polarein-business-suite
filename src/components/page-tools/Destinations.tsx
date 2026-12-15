"use client";

/* Where a page can go: My pages, each teamspace, and their pages as an indented, searchable list. Used by Move to… and Import. */
import { useEffect, useMemo, useState } from "react";
import { listMoveTargets } from "@/server/page-tools";
import type { MoveTargets } from "@/server/page-data";
import { Input } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";

export type Destination = { parentId: string | null; teamspaceId: string | null; label: string };
type Row = Destination & { key: string; depth: number; icon: React.ReactNode; path: string };

let cache: MoveTargets | null = null;

/** Rows for the targets; `exclude` and everything under it are left out (a page can't move inside itself). */
function rowsOf(t: MoveTargets, exclude?: string): Row[] {
  const kids = new Map<string | null, MoveTargets["pages"]>();
  for (const p of t.pages) kids.set(p.parentId, [...(kids.get(p.parentId) ?? []), p]);
  const out: Row[] = [];
  const walk = (parentId: string | null, home: string | null, depth: number, path: string) => {
    for (const p of kids.get(parentId) ?? []) {
      if (p.id === exclude || (parentId === null && p.teamspaceId !== home)) continue;
      const label = p.title || "Untitled";
      out.push({ key: p.id, parentId: p.id, teamspaceId: p.teamspaceId, label, depth, icon: <span className="w-4 text-center text-sm">{p.iconEmoji ?? "📄"}</span>, path: `${path} / ${label}` });
      walk(p.id, home, depth + 1, `${path} / ${label}`);
    }
  };
  out.push({ key: "mine", parentId: null, teamspaceId: null, label: "My pages", depth: 0, icon: <TeamspaceIcon emoji={null} size={14} />, path: "My pages" });
  walk(null, null, 1, "My pages");
  for (const ts of t.teamspaces) {
    out.push({ key: ts.id, parentId: null, teamspaceId: ts.id, label: ts.name, depth: 0, icon: <TeamspaceIcon emoji={ts.iconEmoji} url={ts.iconUrl} size={14} />, path: ts.name });
    walk(null, ts.id, 1, ts.name);
  }
  return out;
}

/** `editable`: only these teamspaces (and My pages) are offered, the ones the person can change. */
export function Destinations({ exclude, selected, editable, onSelect }: { exclude?: string; selected?: string | null; editable?: Set<string>; onSelect: (d: Destination & { key: string }) => void }) {
  const [targets, setTargets] = useState<MoveTargets | null>(cache);
  const [q, setQ] = useState("");
  useEffect(() => {
    void listMoveTargets().then((t) => setTargets((cache = t)));
  }, []);
  const rows = useMemo(() => (targets ? rowsOf(targets, exclude) : []).filter((r) => !editable || !r.teamspaceId || editable.has(r.teamspaceId)), [targets, exclude, editable]);
  const query = q.trim().toLowerCase();
  const shown = query ? rows.filter((r) => r.path.toLowerCase().includes(query)) : rows;
  return (
    <div className="flex flex-col gap-2">
      <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages and teamspaces" aria-label="Search destinations" autoFocus />
      <ul role="listbox" aria-label="Destinations" className="-mx-1 flex max-h-[min(360px,50dvh)] flex-col overflow-y-auto">
        {!targets ? <li className="px-2 py-1.5 text-sm text-ink-3">Loading…</li> : null}
        {targets && !shown.length ? <li className="px-2 py-1.5 text-sm text-ink-3">Nothing matches “{q}”.</li> : null}
        {shown.map((r) => (
          <li key={r.key} role="option" aria-selected={selected === r.key}>
            <button
              type="button"
              onClick={() => onSelect(r)}
              style={{ paddingLeft: query ? 8 : 8 + r.depth * 16 }}
              className={cx("flex min-h-8 w-full min-w-0 items-center gap-2 rounded-sm pr-2 text-left text-base transition-colors", selected === r.key ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-hover hover:text-ink", r.depth === 0 && !query && "font-medium")}
            >
              {r.icon}
              <span className="truncate">{query ? r.path : r.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

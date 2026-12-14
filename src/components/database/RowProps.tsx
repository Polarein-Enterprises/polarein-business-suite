"use client";

/* A database row's properties, as a compact editable list above its page body. */
import Link from "next/link";
import { useOptimistic, useTransition } from "react";
import { setCell, updateProp } from "@/server/database-actions";
import type { Prop, PropOption } from "@/lib/db-props";
import { IconTable } from "@/components/ui/icons";
import { Cell, TYPE_ICON, type Person } from "./cells";

export function RowProps({ rowId, database, props, values, people }: { rowId: string; database: { id: string; title: string }; props: Prop[]; values: Record<string, unknown>; people: Person[] }) {
  const [state, update] = useOptimistic({ props, values }, (s, f: (s: { props: Prop[]; values: Record<string, unknown> }) => typeof s) => f(s));
  const [, start] = useTransition();
  const shown = state.props.filter((p) => p.type !== "title");
  const act = (f: Parameters<typeof update>[0], call: () => Promise<{ ok: boolean; error?: string }>) =>
    new Promise<void>((resolve) =>
      start(async () => {
        update(f);
        const r = await call();
        if (!r.ok) alert(r.error);
        resolve();
      }),
    );
  return (
    <section aria-label="Properties" className="mx-auto mb-6 flex max-w-[720px] flex-col">
      <Link href={`/p/${database.id}`} className="mb-2 flex w-fit items-center gap-1.5 text-sm text-ink-3 hover:text-ink">
        <IconTable size={14} /> {database.title || "Untitled"}
      </Link>
      <dl className="flex flex-col border-y border-line">
        {shown.map((p) => {
          const Icon = TYPE_ICON[p.type];
          return (
            <div key={p.id} className="grid grid-cols-[160px_minmax(0,1fr)] items-center border-b border-line last:border-b-0">
              <dt className="flex h-9 items-center gap-2 text-sm text-ink-3">
                <Icon size={14} className="shrink-0" />
                <span className="truncate">{p.name}</span>
              </dt>
              <dd>
                <Cell
                  prop={p}
                  value={state.values[p.id] ?? null}
                  people={people}
                  label={p.name}
                  onChange={(v) => act((s) => ({ ...s, values: { ...s.values, [p.id]: v } }), () => setCell(rowId, p.id, v))}
                  onOptions={(options: PropOption[]) => act((s) => ({ ...s, props: s.props.map((x) => (x.id === p.id ? { ...x, options } : x)) }), () => updateProp(p.id, { options }))}
                />
              </dd>
            </div>
          );
        })}
        {!shown.length ? <p className="py-2 text-sm text-ink-3">This table has no columns besides its title.</p> : null}
      </dl>
    </section>
  );
}

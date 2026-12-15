"use client";

/* A database row's properties, as a compact editable list above its page body. */
import Link from "next/link";
import { useOptimistic, useTransition, type ReactNode } from "react";
import { setCell, updateProp } from "@/server/database-actions";
import type { PropOption, RowMeta } from "@/lib/props/types";
import type { AnyProp as Prop } from "@/lib/props/registry";
import { IconTable } from "@/components/ui/icons";
import { Cell, TYPE_ICON, type Person } from "./cells";

const isBlank = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
const NO_PLACEHOLDER = new Set<string>(["checkbox", "formula", "rollup", "button", "subtable", "created_time", "edited_time", "created_by", "edited_by", "unique_id", "rating", "progress", "sla", "status_history", "vote", "verification", "approval"]);

export function RowProps({
  rowId,
  database,
  props,
  values,
  people,
  computed,
  meta,
  footer,
}: {
  rowId: string;
  database: { id: string; title: string };
  props: Prop[];
  values: Record<string, unknown>;
  people: Person[];
  /** Formula and rollup results, and created/edited/number, for the types that read them (1D passes them through getRowContext). */
  computed?: Record<string, unknown>;
  meta?: Partial<RowMeta>;
  /** Under the list, e.g. "Add a property" in a row peek. */
  footer?: ReactNode;
}) {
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
      <Link href={`/p/${database.id}`} className="-ml-1.5 mb-2 flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
        <IconTable size={14} /> {database.title || "Untitled"}
      </Link>
      <dl className="flex flex-col gap-px border-b border-line pb-4">
        {shown.map((p) => {
          const Icon = TYPE_ICON[p.type];
          return (
            <div key={p.id} className="-mx-1.5 grid grid-cols-[minmax(96px,35%)_minmax(0,1fr)] items-center rounded-sm px-1.5 transition-colors hover:bg-hover sm:grid-cols-[160px_minmax(0,1fr)]">
              <dt className="flex h-9 items-center gap-2 text-sm text-ink-3" title={p.description ?? undefined}>
                <Icon size={14} className="shrink-0 text-ink-4" />
                <span className="truncate">{p.name}</span>
              </dt>
              {/* Values read as one left-aligned column here; numbers right-align only in table columns. */}
              <dd className="relative min-w-0 [&_.justify-end]:justify-start [&_.text-right]:text-left">
                {/* A faint "Empty" under a blank value, so an unset property reads as a click target (checkboxes and computed columns show their own state). */}
                {isBlank(state.values[p.id]) && !NO_PLACEHOLDER.has(p.type) ? (
                  <span aria-hidden className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-sm text-ink-4">
                    Empty
                  </span>
                ) : null}
                <Cell
                  prop={p}
                  value={state.values[p.id] ?? null}
                  row={{ id: rowId, title: "", props: state.values, computed, meta }}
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
        {footer}
      </dl>
    </section>
  );
}

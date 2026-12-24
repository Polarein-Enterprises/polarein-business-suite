"use client";

/* A database row's properties, as a compact editable list above its page body. */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useState, useTransition, type ReactNode } from "react";
import { addProp, setCell, updateProp } from "@/server/database-actions";
import type { PropOption, RowMeta } from "@/lib/props/types";
import type { AnyProp as Prop } from "@/lib/props/registry";
import { IconTable } from "@/components/ui/icons";
import { Cell, type Person } from "./cells";
import { PropLabelMenu, propHint } from "./PropLabel";
import { enableDependencies } from "@/server/relation-actions";
import { AddColumn, DEPENDENCY } from "./AddPropertyPopup";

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
  canEditSchema = false,
  onHide,
}: {
  rowId: string;
  database: { id: string; title: string; closed?: boolean };
  props: Prop[];
  values: Record<string, unknown>;
  people: Person[];
  /** Formula and rollup results, and created/edited/number, for the types that read them (1D passes them through getRowContext). */
  computed?: Record<string, unknown>;
  meta?: Partial<RowMeta>;
  /** Under the list, e.g. "Add a property" in a row peek. */
  footer?: ReactNode;
  /** Can edit the table (and its schema isn't locked): labels open the property menu. Otherwise they're plain text. */
  canEditSchema?: boolean;
  /** A view context (the peek): the label menu offers "Hide in this view". */
  onHide?: (propId: string) => void;
}) {
  const [state, update] = useOptimistic({ props, values }, (s, f: (s: { props: Prop[]; values: Record<string, unknown> }) => typeof s) => f(s));
  const [, start] = useTransition();
  const router = useRouter();
  const t = useTranslations("database.rowProps");
  // Renames, icons and retypes show at once; the server's answer (a new `props`) replaces them.
  const [local, setLocal] = useState<Record<string, Partial<Prop> | "delete">>({});
  useEffect(() => setLocal({}), [props]);
  const shown = state.props.flatMap((p) => (p.type === "title" || local[p.id] === "delete" ? [] : [{ ...p, ...(local[p.id] as Partial<Prop> | undefined) } as Prop]));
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
    <section aria-label={t("properties")} className="mx-auto mb-6 flex max-w-[720px] flex-col">
      {database.closed ? null : (
        <Link href={`/p/${database.id}`} className="-ml-1.5 mb-2 flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          <IconTable size={14} /> {database.title || t("untitled")}
        </Link>
      )}
      <dl className="flex flex-col gap-px border-b border-line pb-4">
        {shown.map((p) => {
          return (
            <div key={p.id} className="-mx-1.5 grid grid-cols-[minmax(96px,35%)_minmax(0,1fr)] items-center rounded-sm px-1.5 transition-colors hover:bg-hover sm:grid-cols-[160px_minmax(0,1fr)]">
              <dt className="flex h-9 items-center gap-2 text-sm text-ink-3" title={propHint(p)}>
                <PropLabelMenu prop={p} canEdit={canEditSchema} onHide={onHide ? () => (onHide(p.id), setLocal((l) => ({ ...l, [p.id]: "delete" }))) : undefined} onLocal={(patch) => setLocal((l) => ({ ...l, [p.id]: patch === "delete" ? "delete" : { ...(l[p.id] as object), ...patch } }))} />
              </dt>
              {/* Values read as one left-aligned column here; numbers right-align only in table columns. */}
              <dd className="relative min-w-0 [&_.justify-end]:justify-start [&_.text-right]:text-left">
                {/* A faint "Empty" under a blank value, so an unset property reads as a click target (checkboxes and computed columns show their own state; a formula with no formula yet offers "Add formula" to editors). */}
                {(p.type === "formula" ? isBlank(computed?.[p.id]) && Boolean(p.config?.formula?.text?.trim() || !canEditSchema) : isBlank(state.values[p.id]) && !NO_PLACEHOLDER.has(p.type)) ? (
                  <span aria-hidden className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-sm text-ink-4">
                    {t("empty")}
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
        {!shown.length ? <p className="py-2 text-sm text-ink-3">{t("noColumns")}</p> : null}
        {footer !== undefined ? footer : canEditSchema && database.id ? (
          <AddColumn
            label={t("addProperty")}
            props={state.props}
            onAdd={async (name, type) => {
              if (type === DEPENDENCY) (await enableDependencies(database.id), router.refresh());
              if (type === DEPENDENCY) return undefined;
              const r = await addProp(database.id, { name, type: type as never });
              router.refresh();
              return r.ok ? r.data : undefined;
            }}
          />
        ) : null}
      </dl>
    </section>
  );
}

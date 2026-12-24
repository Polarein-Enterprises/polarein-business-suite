"use client";

/*
 * 7.9: conditions on a row (a `FilterGroup`), edited in place with the table's own filter rows. Used by alert rules and
 * by workflow conditions. A condition on a column that is not in `props` (deleted, or hidden from this person) says so:
 * one without a
 * value too: the server would refuse to save it, so the caller disables Save with `conditionProblem`.
 */
import { useTranslations } from "next-intl";
import type { Person } from "@/components/database/cells";
import { cx } from "@/components/ui/cx";
import { GroupBox } from "@/components/database/toolbar/FilterEditor";
import type { Prop } from "@/lib/props/types";
import { filterProblem, filterValues } from "@/lib/views/exact";
import type { FilterGroup } from "@/lib/views/spec";

export type ConditionProblem = { key: "badFilter" | "noValue" | "columnChanged"; column: string };

/**
 * Why a draft condition can't be saved, or null: what the server's own check (lib/views/exact) can tell here. A column
 * not in `props` is deleted or hidden from this person. The caller disables Save while there is one.
 */
export function conditionProblem(filter: FilterGroup, props: Prop[], people: { id: string }[]): ConditionProblem | null {
  const found = filterProblem(filter, props, { people: new Set(people.map((p) => p.id)), rows: new Set(filterValues(filter)), unreadable: new Set() });
  if (!found) return null;
  return { key: found.reason === "column_deleted" ? "badFilter" : found.reason === "value_gone" ? "noValue" : "columnChanged", column: found.column ?? "" };
}

export function ConditionPicker({ filter, onChange, props, people, quiet }: { filter: FilterGroup; onChange: (f: FilterGroup) => void; props: Prop[]; people: Person[]; /** The caller shows conditionProblem itself. */ quiet?: boolean }) {
  const t = useTranslations("alerts.form");
  const problem = conditionProblem(filter, props, people);
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <GroupBox group={filter} depth={1} props={props} people={people} onChange={onChange} />
      {problem && !quiet ? (
        <p role="alert" className={cx("text-sm", problem.key === "noValue" ? "text-ink-3" : "text-danger-ink")}>
          {t(problem.key, { column: problem.column })}
        </p>
      ) : null}
    </div>
  );
}

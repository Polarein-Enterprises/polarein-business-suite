"use client";

/*
 * 7.9: who to tell (the `Recipients` shape of lib/automations/types). Used by alert rules and by a workflow's notify step:
 * nothing here knows about either. Text: messages/en/alerts.json ("form").
 */
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { RECIPIENT_ROLES, type Recipients } from "@/lib/automations/types";

/** An on/off choice that stays visible: 44 px high on phones. */
export function Chip({ on, onClick, disabled, title, children }: { on: boolean; onClick: () => void; disabled?: boolean; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cx(
        "inline-flex h-11 items-center gap-1.5 rounded-sm border px-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark) disabled:opacity-45 min-[768px]:h-8",
        on ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-surface-raised text-ink-2 shadow-xs hover:bg-hover hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

export function ChipGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium text-ink-3">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1">
        {children}
      </div>
    </div>
  );
}

const flip = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

export function RecipientPicker({ value, onChange, columns, people, client = true }: {
  value: Recipients;
  onChange: (r: Recipients) => void;
  /** The table's Person columns. */
  columns: { id: string; name: string }[];
  people: { id: string; name: string }[];
  /** Offer "the row's client". */
  client?: boolean;
}) {
  const t = useTranslations("alerts.form");
  return (
    <div className="flex flex-col gap-3">
      {columns.length ? (
        <ChipGroup label={t("columns")}>
          {columns.map((c) => (
            <Chip key={c.id} on={value.personProps.includes(c.id)} onClick={() => onChange({ ...value, personProps: flip(value.personProps, c.id) })}>
              {c.name}
            </Chip>
          ))}
        </ChipGroup>
      ) : null}
      <ChipGroup label={t("roles")}>
        {RECIPIENT_ROLES.map((r) => (
          <Chip key={r} on={value.roles.includes(r)} onClick={() => onChange({ ...value, roles: flip(value.roles, r) })}>
            {t(r)}
          </Chip>
        ))}
        {client ? (
          <Chip on={value.rowClient} onClick={() => onChange({ ...value, rowClient: !value.rowClient })}>
            {t("client")}
          </Chip>
        ) : null}
      </ChipGroup>
      <div className="-m-0.5 max-h-40 overflow-y-auto overscroll-contain p-0.5">
        <ChipGroup label={t("people")}>
          {people.map((p) => (
            <Chip key={p.id} on={value.userIds.includes(p.id)} onClick={() => onChange({ ...value, userIds: flip(value.userIds, p.id) })}>
              {p.name}
            </Chip>
          ))}
        </ChipGroup>
      </div>
    </div>
  );
}

"use client";

/* Group popover: group and sub-group by a property, with date and number buckets, order and "hide empty groups". */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconProjects } from "@/components/ui/icons";
import type { Prop } from "@/lib/props/types";
import { kindOf, type Bucket, type GroupBy } from "@/lib/views/spec";
import { activeTrigger, checkClass, inputClass, popClass, selectClass } from "./styles";

const DATE_BUCKETS = ["relative", "day", "week", "month", "quarter", "year"] as const;
/** Properties a view can group by: everything with a value except text-heavy ones. */
export const groupable = (p: Prop) => kindOf(p) !== "none" && !["title", "text", "url", "email", "phone", "files"].includes(p.type);

export function GroupEditor({ props, group, subGroup, onChange, disabled }: { props: Prop[]; group: GroupBy | null; subGroup: GroupBy | null; onChange: (g: GroupBy | null, sub: GroupBy | null) => void; disabled?: boolean }) {
  const t = useTranslations("databaseViews");
  const choices = props.filter(groupable);
  const name = group && props.find((p) => p.id === group.propId)?.name;
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <Button size="sm" variant="ghost" icon={<IconProjects size={14} />} disabled={disabled} className={cx(group && activeTrigger)}>
          <span className="max-sm:sr-only">{name ? t("groupBy.buttonNamed", { name }) : t("groupBy.button")}</span>
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("groupBy.button")}>
          <GroupFields label={t("groupBy.by")} props={choices} all={props} g={group} onChange={(g) => onChange(g && { ...g, auto: undefined }, g ? subGroup : null)} />
          {group ? <GroupFields label={t("groupBy.subBy")} props={choices.filter((p) => p.id !== group.propId)} all={props} g={subGroup} onChange={(s) => onChange(group, s)} /> : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function GroupFields({ label, props, all, g, onChange }: { label: string; props: Prop[]; all: Prop[]; g: GroupBy | null; onChange: (g: GroupBy | null) => void }) {
  const t = useTranslations("databaseViews");
  const prop = g && all.find((p) => p.id === g.propId);
  const kind = prop ? kindOf(prop) : null;
  const size = g?.bucket && typeof g.bucket === "object" ? g.bucket.size : "";
  return (
    <fieldset className="flex flex-col gap-2 border-b border-line pb-3 last:border-0 last:pb-0">
      <legend className="pb-1 text-xs font-medium text-ink-3">{label}</legend>
      <select
        aria-label={label}
        value={g?.propId ?? ""}
        onChange={(e) => {
          const p = all.find((x) => x.id === e.target.value);
          onChange(p ? { propId: p.id, hideEmpty: g?.hideEmpty ?? false, order: "asc", collapsed: [], ...(kindOf(p) === "date" ? { bucket: "relative" as const } : {}) } : null);
        }}
        className={cx(selectClass, "w-full")}
      >
        <option value="">{t("none")}</option>
        {props.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {g && kind === "date" ? (
        <select aria-label={t("groupBy.dateBuckets")} value={typeof g.bucket === "string" ? g.bucket : "relative"} onChange={(e) => onChange({ ...g, bucket: e.target.value as Bucket, collapsed: [] })} className={cx(selectClass, "w-full")}>
          {DATE_BUCKETS.map((k) => (
            <option key={k} value={k}>
              {t(`bucket.${k}`)}
            </option>
          ))}
        </select>
      ) : null}
      {g && kind === "number" ? (
        <label className="flex items-center gap-2 text-sm text-ink-2">
          {t("groupBy.bucketSize")}
          <input
            type="number"
            min={0}
            placeholder={t("groupBy.eachValue")}
            value={size}
            onChange={(e) => {
              const n = Number(e.target.value);
              const { bucket: _, ...rest } = g;
              onChange(n > 0 ? { ...rest, bucket: { size: n }, collapsed: [] } : { ...rest, collapsed: [] });
            }}
            className={cx(inputClass, "w-28")}
          />
        </label>
      ) : null}
      {g ? (
        <>
          <select aria-label={t("groupBy.order")} value={g.order === "desc" ? "desc" : "asc"} onChange={(e) => onChange({ ...g, order: e.target.value as "asc" | "desc" })} className={cx(selectClass, "w-full")}>
            <option value="asc">{kind === "select" || kind === "status" ? t("groupBy.optionOrder") : t("groupBy.ascending")}</option>
            <option value="desc">{kind === "select" || kind === "status" ? t("groupBy.reversed") : t("groupBy.descending")}</option>
          </select>
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" checked={g.hideEmpty} onChange={(e) => onChange({ ...g, hideEmpty: e.target.checked })} className={checkClass} />
            {t("groupBy.hideEmpty")}
          </label>
        </>
      ) : null}
    </fieldset>
  );
}

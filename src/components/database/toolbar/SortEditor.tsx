"use client";

/* Sort popover: up to 10 sorts, applied in order; drag the handle (or use the arrow keys on it) to reorder. */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconClose, IconGrip, IconPlus, IconSort } from "@/components/ui/icons";
import type { Prop } from "@/lib/props/types";
import type { ViewSort } from "@/lib/views/spec";
import { orderWords } from "./logic";
import { activeTrigger, dragList, moveItem, selectClass, typeItem, widePopClass } from "./styles";

export function SortEditor({ props, sorts, onChange, disabled }: { props: Prop[]; sorts: ViewSort[]; onChange: (s: ViewSort[]) => void; disabled?: boolean }) {
  const t = useTranslations("databaseViews");
  const unused = props.filter((p) => !sorts.some((s) => s.propId === p.id));
  const set = (i: number, s: ViewSort) => onChange(sorts.map((x, j) => (j === i ? s : x)));
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <Button size="sm" variant="ghost" icon={<IconSort size={14} />} disabled={disabled} className={cx(sorts.length && activeTrigger)}>
          <span className="max-sm:sr-only">{t("sort.button")}</span>{sorts.length ? <span className="num opacity-75">{sorts.length}</span> : null}
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={cx(widePopClass, "w-[min(26rem,calc(100vw-24px))]")} aria-label={t("sort.popover")}>
          {sorts.length ? null : <p className="text-sm text-ink-3">{t("sort.empty")}</p>}
          <ul className="flex flex-col gap-2">
            {sorts.map((s, i) => {
              const words = orderWords(props.find((p) => p.id === s.propId));
              const d = dragList(i, sorts.length, (from, to) => onChange(moveItem(sorts, from, to)));
              return (
                <li key={s.propId} data-drag-row className="flex items-center gap-2" {...d.row}>
                  <button type="button" aria-label={t("sort.drag")} className="inline-flex size-8 shrink-0 cursor-grab items-center justify-center rounded-sm text-ink-4 hover:bg-hover hover:text-ink" {...d.grip}>
                    <IconGrip size={14} />
                  </button>
                  <select aria-label={t("sort.by")} value={s.propId} onChange={(e) => set(i, { ...s, propId: e.target.value })} className={cx(selectClass, "min-w-0 flex-1")}>
                    {props
                      .filter((p) => p.id === s.propId || unused.includes(p))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                  <select aria-label={t("sort.direction")} value={s.dir} onChange={(e) => set(i, { ...s, dir: e.target.value as ViewSort["dir"] })} className={cx(selectClass, "min-w-0 flex-1")}>
                    <option value="asc">{t(`sort.order.${words}.asc`)}</option>
                    <option value="desc">{t(`sort.order.${words}.desc`)}</option>
                  </select>
                  <button type="button" aria-label={t("sort.remove")} onClick={() => onChange(sorts.filter((_, j) => j !== i))} className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink max-md:size-11">
                    <IconClose size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center gap-1">
            {unused.length && sorts.length < 10 ? (
              <button type="button" className={cx(typeItem, "w-auto max-md:min-h-11")} onClick={() => onChange([...sorts, { propId: unused[0].id, dir: "asc" }])}>
                <IconPlus size={14} /> {t("sort.add")}
              </button>
            ) : null}
            {sorts.length ? (
              <button type="button" className={cx(typeItem, "ml-auto w-auto max-md:min-h-11")} onClick={() => onChange([])}>
                {t("sort.clear")}
              </button>
            ) : null}
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

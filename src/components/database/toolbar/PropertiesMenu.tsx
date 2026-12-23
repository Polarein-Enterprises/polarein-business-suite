"use client";

/* Properties popover: show or hide each column in this view and drag to set its order. The title always shows. */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconEye, IconEyeOff, IconGrip, IconSliders } from "@/components/ui/icons";
import type { Prop } from "@/lib/props/types";
import type { ViewProp } from "@/lib/views/spec";
import { dragList, moveItem, popClass } from "./styles";

export function PropertiesMenu({ props, value, onChange, disabled }: { props: Prop[]; value: ViewProp[]; onChange: (v: ViewProp[]) => void; disabled?: boolean }) {
  const t = useTranslations("databaseViews");
  const byId = new Map(props.map((p) => [p.id, p]));
  const list = value.filter((v) => byId.has(v.id));
  const hidden = list.filter((v) => !v.visible && byId.get(v.id)!.type !== "title").length;
  const set = (id: string, visible: boolean) => onChange(list.map((v) => (v.id === id ? { ...v, visible } : v)));
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <Button size="sm" variant="ghost" icon={<IconSliders size={14} />} disabled={disabled} className={cx(hidden && "bg-hover! text-ink!")}>
          <span className="max-sm:sr-only">{t("properties.title")}</span>{hidden ? <span className="num text-ink-3">{t("properties.hidden", { count: hidden })}</span> : null}
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("properties.title")}>
          <ul className="flex max-h-96 flex-col overflow-auto">
            {list.map((v, i) => {
              const p = byId.get(v.id)!;
              const d = dragList(i, list.length, (from, to) => onChange(moveItem(list, from, to)));
              const title = p.type === "title";
              return (
                <li key={v.id} data-drag-row className="flex h-8 items-center gap-1 rounded-sm transition-colors hover:bg-hover" {...d.row}>
                  <button type="button" aria-label={t("properties.drag", { name: p.name })} className="inline-flex size-8 shrink-0 cursor-grab items-center justify-center text-ink-4 hover:text-ink" {...d.grip}>
                    <IconGrip size={14} />
                  </button>
                  <span className={cx("min-w-0 flex-1 truncate text-base", v.visible || title ? "text-ink" : "text-ink-3")}>{p.name}</span>
                  <button
                    type="button"
                    disabled={title}
                    aria-pressed={v.visible || title}
                    aria-label={t(title ? "properties.always" : v.visible ? "properties.hide" : "properties.show", { name: p.name })}
                    onClick={() => set(v.id, !v.visible)}
                    className={cx("inline-flex size-8 items-center justify-center rounded-sm hover:bg-hover hover:text-ink disabled:opacity-45", v.visible || title ? "text-ink-2" : "text-ink-4")}
                  >
                    {v.visible || title ? <IconEye size={14} /> : <IconEyeOff size={14} />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-between border-t border-line pt-2">
            <Button size="sm" variant="ghost" onClick={() => onChange(list.map((v) => ({ ...v, visible: false })))}>
              {t("properties.hideAll")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onChange(list.map((v) => ({ ...v, visible: true })))}>
              {t("properties.showAll")}
            </Button>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

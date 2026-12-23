"use client";
/* 7.3: the person's font for meeting notes (setting "meetings.notesFont"), the same on every meeting. */
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { CSSProperties } from "react";
import { BASE_FONTS, MORE_FONTS, fontStack, type PageFont } from "@/lib/page-fonts";
import { updateSettings } from "@/server/settings-actions";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { OFFLINE } from "./shared";

/** The editor's own font variables, as PageView's pageStyle sets them; nothing for "default". */
export function notesStyle(font: string): CSSProperties | undefined {
  const stack = fontStack(font);
  return stack ? ({ "--font-editor": stack, "--font-headings": stack } as CSSProperties) : undefined;
}

const GROUPS = ["Sans", "Serif", "Display", "Mono"] as const;

export function NotesFont({ value, onPick, fail }: { value: string; onPick: (id: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.summary");
  const tg = useTranslations("page.menu.fontGroup");
  const tc = useTranslations("settings.choices.meetings.notesFont");

  const pick = async (id: string) => {
    onPick(id);
    const r = await updateSettings({ "meetings.notesFont": id }).catch(() => ({ ok: false as const, error: OFFLINE }));
    if (!r.ok) {
      onPick(value);
      fail(r.error ?? OFFLINE);
    }
  };
  const row = (x: PageFont, label: string) => (
    <button
      key={x.id}
      type="button"
      role="radio"
      aria-checked={value === x.id}
      onClick={() => void pick(x.id)}
      style={{ fontFamily: x.stack }}
      className={cx("flex h-8 w-full shrink-0 items-center rounded-sm px-2 text-left text-base outline-none hover:bg-hover focus-visible:bg-hover pointer-coarse:min-h-11", value === x.id ? "bg-accent-soft text-ink" : "text-ink-2")}
    >
      {label}
    </button>
  );

  return (
    <Popover
      align="end"
      label={t("font")}
      className="w-60 p-1"
      trigger={<Button size="sm" variant="ghost" className="ml-auto pointer-coarse:min-h-11">{t("font")}</Button>}
    >
      <div role="radiogroup" aria-label={t("font")} className="flex max-h-[min(60dvh,26rem)] flex-col overflow-y-auto">
        {BASE_FONTS.map((x) => row(x, tc(x.id)))}
        {GROUPS.map((g) => (
          <div key={g}>
            <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-ink-3">{tg(g)}</p>
            {MORE_FONTS.filter((x) => x.group === g).map((x) => row(x, x.label))}
          </div>
        ))}
      </div>
      <div className="mt-1 border-t border-line pt-1">
        <Link href="/settings/preferences#typography" className="flex min-h-8 items-center rounded-sm px-2 text-sm text-accent-text hover:bg-hover pointer-coarse:min-h-11">
          {t("appFont")}
        </Link>
      </div>
    </Popover>
  );
}

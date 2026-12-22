"use client";

/*
 * The keyboard shortcuts window (⌘/ or Ctrl+/, the ⌘ button on the page's top bar): every shortcut from src/lib/shortcuts.ts in the form for
 * this platform. The ones PBS handles itself (EDITABLE) can be changed: click the keys, press the new ones. A combination another
 * shortcut already uses is refused. Changes are kept per person (src/server/shortcut-actions.ts).
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { getShortcuts, saveShortcuts } from "@/server/shortcut-actions";
import { Dialog } from "@/components/ui/Dialog";
import { Kbd } from "@/components/ui/Kbd";
import { IconUndo } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { bindingFrom, conflictWith, EDITABLE, formatKeys, getShortcutOverrides, GROUPS, isMac, isTyping, keysOf, matches, setShortcutOverrides, SHORTCUTS, SHORTCUTS_CHANGED, SHORTCUTS_EVENT, type ShortcutId } from "@/lib/shortcuts";

export function ShortcutSheet() {
  const t = useTranslations("shell.shortcuts");
  const [open, setOpen] = useState(false);
  const [, tick] = useState(0);
  const [rec, setRec] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<{ id: ShortcutId; text: string } | null>(null);
  const apply = useCallback((o: Record<string, string>) => (setShortcutOverrides(o), window.dispatchEvent(new Event(SHORTCUTS_CHANGED)), tick((n) => n + 1)), []);
  useEffect(() => void getShortcuts().then(apply, () => {}), [apply]);
  useEffect(() => {
    const show = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || !matches(e, keysOf("shortcuts"), isMac()) && !(!getShortcutOverrides().shortcuts && matches(e, "?", isMac()) && !isTyping(e.target))) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener(SHORTCUTS_EVENT, show);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(SHORTCUTS_EVENT, show);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const mac = isMac();
  const change = async (id: ShortcutId, keys: string | null) => {
    const next = { ...getShortcutOverrides() };
    if (keys === null || keys === SHORTCUTS.find((s) => s.id === id)!.keys) delete next[id];
    else next[id] = keys;
    const r = await saveShortcuts(next);
    if (!r.ok) return setError({ id, text: r.error });
    setError(null);
    apply(r.data);
  };
  // While a row is recording, the next combination is taken before anything else (including this window's own keys) sees it.
  useEffect(() => {
    if (!rec) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRec(null);
      const keys = bindingFrom(e, mac);
      if (!keys) return;
      const other = conflictWith(rec, keys, mac);
      if (other) return setError({ id: rec, text: t("alreadyUsed", { keys: formatKeys(keys, mac), label: t(`labels.${other.id}`) }) });
      setRec(null);
      void change(rec, keys);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), setRec(null), setError(null))} title={t("title")} className="max-w-2xl">
      <div className="gap-8 min-[640px]:columns-2">
        {GROUPS.map((g) => (
          <section key={g} className="mb-5 break-inside-avoid">
            <h3 className="mb-1 text-xs font-medium text-ink-3">{t(`groups.${g}`)}</h3>
            <ul className="flex flex-col divide-y divide-line-faint">
              {SHORTCUTS.filter((s) => s.group === g).map((s) => {
                const editable = (EDITABLE as readonly string[]).includes(s.id);
                const changed = Boolean(getShortcutOverrides()[s.id]);
                const mine = error?.id === s.id;
                return (
                  <li key={s.id} className="flex min-h-9 flex-col justify-center py-1 text-base text-ink">
                    <span className="flex items-center justify-between gap-3">
                      {t(`labels.${s.id}`)}
                      <span className="flex items-center gap-1">
                        {changed ? (
                          <button type="button" aria-label={t("resetNamed", { label: t(`labels.${s.id}`) })} title={t("reset")} onClick={() => void change(s.id, null)} className="grid size-6 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
                            <IconUndo size={13} />
                          </button>
                        ) : null}
                        {editable ? (
                          <button type="button" aria-label={t("change", { label: t(`labels.${s.id}`) })} onClick={() => (setError(null), setRec(rec === s.id ? null : s.id))} className={cx("flex gap-1 rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-accent", rec === s.id && "ring-2 ring-accent")}>
                            {rec === s.id ? <Kbd>{t("pressKeys")}</Kbd> : <Kbd>{formatKeys(keysOf(s.id), mac)}</Kbd>}
                            {"alt" in s && !changed && rec !== s.id ? <Kbd>{formatKeys(s.alt, mac)}</Kbd> : null}
                          </button>
                        ) : (
                          <span className="flex gap-1">
                            <Kbd>{formatKeys(s.keys, mac)}</Kbd>
                            {"alt" in s ? <Kbd>{formatKeys(s.alt, mac)}</Kbd> : null}
                          </span>
                        )}
                      </span>
                    </span>
                    {mine ? (
                      <span role="alert" className="pb-1 text-xs text-danger-ink">
                        {error.text}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

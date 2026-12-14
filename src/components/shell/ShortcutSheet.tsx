"use client";

/* The ? sheet (workspace-plan §4.7): every shortcut from src/lib/shortcuts.ts, in the form for this platform. */
import { useEffect, useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Kbd } from "@/components/ui/Kbd";
import { formatKeys, GROUPS, isMac, isTyping, matches, SHORTCUTS, SHORTCUTS_EVENT } from "@/lib/shortcuts";

export function ShortcutSheet() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target) || !matches(e, "?", isMac())) return;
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
  const mac = open && isMac();
  return (
    <Dialog open={open} onOpenChange={setOpen} title="Keyboard shortcuts" className="max-w-2xl">
      <div className="gap-8 min-[640px]:columns-2">
        {GROUPS.map((g) => (
          <section key={g} className="mb-5 break-inside-avoid">
            <h3 className="mb-1 text-xs font-medium text-ink-3">{g}</h3>
            <ul className="flex flex-col divide-y divide-line-faint">
              {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                <li key={s.id} className="flex h-9 items-center justify-between gap-3 text-base text-ink">
                  {s.label}
                  <span className="flex gap-1">
                    <Kbd>{formatKeys(s.keys, mac)}</Kbd>
                    {"alt" in s ? <Kbd>{formatKeys(s.alt, mac)}</Kbd> : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

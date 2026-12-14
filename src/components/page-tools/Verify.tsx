"use client";

/*
 * 4C page verification. VerifyBadge sits in the page header ("Verified" or "Expired", details on hover);
 * VerifyMenu is the PageMenu submenu that verifies for 7/30/90 days or indefinitely, or removes it.
 * Both read one shared state per page (fetched once, updated after each change).
 */
import { DropdownMenu as DM } from "radix-ui";
import { useEffect, useState } from "react";
import { menuClass, itemClass } from "@/components/database/AddMenu";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconChevronRight, IconWarning } from "@/components/ui/icons";
import { getVerification, setVerification, type Verification } from "@/server/verify-actions";

const EVENT = "pbs:verification";
const cache = new Map<string, Verification>();

function useVerification(pageId: string) {
  const [v, setV] = useState<Verification | undefined>(cache.get(pageId));
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ pageId: string; v: Verification }>).detail;
      if (d.pageId === pageId) setV(d.v);
    };
    window.addEventListener(EVENT, on);
    if (!cache.has(pageId))
      getVerification(pageId)
        .then((r) => (cache.set(pageId, r), setV(r)))
        .catch(() => undefined);
    return () => window.removeEventListener(EVENT, on);
  }, [pageId]);
  return v;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const expired = (v: NonNullable<Verification>) => Boolean(v.until && new Date(v.until).getTime() < Date.now());

export function VerifyBadge({ pageId }: { pageId: string }) {
  const v = useVerification(pageId);
  if (!v) return null;
  const old = expired(v);
  const detail = `${old ? "Verification expired" : "Verified"} by ${v.byName ?? "someone"}${v.until ? `${old ? " on" : " until"} ${day(v.until)}` : ""}`;
  return (
    <span title={detail} className={cx("flex h-6 items-center gap-1 rounded-xs px-1.5 text-sm font-medium", old ? "bg-warning-soft text-warning-ink" : "bg-success-soft text-success-ink")}>
      {old ? <IconWarning size={14} /> : <IconCheck size={14} />}
      {old ? "Expired" : "Verified"}
      <span className="sr-only">: {detail}</span>
    </span>
  );
}

export function VerifyMenu({ pageId, notify }: { pageId: string; notify: (text: string) => void }) {
  const v = useVerification(pageId);
  const set = async (days: number | null) => {
    const r = await setVerification(pageId, days);
    if (!r.ok) return notify(r.error);
    cache.set(pageId, r.data);
    window.dispatchEvent(new CustomEvent(EVENT, { detail: { pageId, v: r.data } }));
    notify(days === null ? "Verification removed" : "Page verified");
  };
  const choices: [number, string][] = [
    [7, "For 7 days"],
    [30, "For 30 days"],
    [90, "For 90 days"],
    [0, "Indefinitely"],
  ];
  return (
    <DM.Sub>
      <DM.SubTrigger className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
        <IconCheck size={15} /> <span className="flex-1">{v ? (expired(v) ? "Verification expired" : "Verified") : "Verify page"}</span> <IconChevronRight size={14} className="text-ink-3" />
      </DM.SubTrigger>
      <DM.Portal>
        <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} w-60`}>
          {v ? (
            <DM.Label className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-ink-3">
              By {v.byName ?? "someone"}
              {v.until ? `, ${expired(v) ? "expired" : "until"} ${day(v.until)}` : ", no expiry"}
            </DM.Label>
          ) : null}
          {choices.map(([days, label]) => (
            <DM.Item key={days} className={itemClass} onSelect={() => void set(days)}>
              {v ? `Re-verify ${label.toLowerCase()}` : `Verify ${label.toLowerCase()}`}
            </DM.Item>
          ))}
          {v ? (
            <DM.Item className={itemClass} onSelect={() => void set(null)}>
              Remove verification
            </DM.Item>
          ) : null}
        </DM.SubContent>
      </DM.Portal>
    </DM.Sub>
  );
}

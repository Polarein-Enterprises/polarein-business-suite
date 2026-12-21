import { initialsOf } from "@/lib/avatar";
import { cx } from "./cx";

/* One avatar (DESIGN.md "Surfaces"): a photo, or initials on the accent tint, or (with `seed`) on one of four tag tints so a person keeps their colour. */
const SIZES = { xs: "size-5 text-xs", sm: "size-6 text-xs", md: "size-7 text-sm", lg: "size-8 text-sm",
  stack: "size-7 text-[11px] tracking-tight",
  guest: "size-9 text-sm", xl: "size-14 text-lg" } as const;
const TINTS = [
  ["--avatar-1", "--tag-blue-ink"],
  ["--avatar-2", "--tag-green-ink"],
  ["--avatar-3", "--tag-amber-ink"],
  ["--avatar-4", "--tag-purple-ink"],
] as const;

export function Avatar({ name, url, size = "sm", seed, className, children }: { name: string; url?: string; size?: keyof typeof SIZES; seed?: string; className?: string; children?: React.ReactNode }) {
  const box = cx("relative grid shrink-0 place-items-center rounded-full font-semibold leading-none", SIZES[size], className);
  if (url) return <img src={url} alt="" className={cx(box, "object-cover")} />;
  const [bg, ink] = seed === undefined ? [] : TINTS[[...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % TINTS.length];
  return (
    <span aria-hidden className={cx(box, !bg && "bg-accent-soft text-accent-text")} style={bg ? { background: `var(${bg})`, color: `var(${ink})` } : undefined}>
      {initialsOf(name) || "?"}
      {children}
    </span>
  );
}

import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { TAG_BG, TAG_INK } from "@/lib/props/registry";
import type { OptionColor } from "@/lib/props/types";

/** A team as a select-option-style tag (the --tag-* colours, as database option chips). */
export function TeamChip({ team, className }: { team: { name: string; color: string; emoji: string | null }; className?: string }) {
  const c = (team.color in TAG_BG ? team.color : "gray") as OptionColor;
  return (
    <span className={cx("inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-xs px-1.5 text-xs font-medium", className)} style={{ background: TAG_BG[c], color: TAG_INK[c] }}>
      {team.emoji ? <TeamspaceIcon emoji={team.emoji} size={12} /> : null}
      <span className="truncate">{team.name}</span>
    </span>
  );
}

export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase() || "?";


/** Kept for the meetings screens; new code imports it from ui/Avatar. */
export { Avatar } from "@/components/ui/Avatar";

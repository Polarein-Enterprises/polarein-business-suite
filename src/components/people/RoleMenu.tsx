"use client";

/*
 * A member's teamspace role as a quiet badge. For owners it opens a menu of the four roles, each with its one-line
 * meaning; the menu stays open while saving and shows the server's refusal (e.g. the last owner) in place.
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useState, useTransition } from "react";
import { IconCheck, IconChevronDown } from "@/components/ui/icons";
import { chevTrigger, cx } from "@/components/ui/cx";
import { TEAMSPACE_ROLES, type TeamspaceRole } from "@/lib/teamspace-roles";
import { setTeamspaceMember } from "@/server/member-actions";

/** Presses inside the menu or on its badge never reach the row underneath (drag sensors, selection). */
const stop = { onPointerDown: (e: React.SyntheticEvent) => e.stopPropagation(), onMouseDown: (e: React.SyntheticEvent) => e.stopPropagation(), onTouchStart: (e: React.SyntheticEvent) => e.stopPropagation(), onClick: (e: React.SyntheticEvent) => e.stopPropagation() };
const badge = "inline-flex h-6 shrink-0 items-center rounded-xs bg-hover pl-1.5 text-xs font-medium text-ink-2";

export function RoleMenu({
  teamspaceId,
  userId,
  role,
  editable,
  onChanged,
  className,
}: {
  teamspaceId: string;
  userId: string;
  role: TeamspaceRole;
  /** Owners only; everyone else sees the badge read-only. */
  editable: boolean;
  onChanged?: () => void;
  className?: string;
}) {
  const t = useTranslations("workspaceTools.people");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  if (!editable) return <span className={cx(badge, className)}>{t(`role.${role}`)}</span>;

  const pick = (next: TeamspaceRole) =>
    start(async () => {
      if (next === role) return setOpen(false);
      const r = await setTeamspaceMember(teamspaceId, userId, { role: next });
      if (!r.ok) return setError(r.error);
      setOpen(false);
      onChanged?.();
    });

  return (
    <DM.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError(undefined);
      }}
    >
      <DM.Trigger asChild {...stop}>
        <button type="button" aria-label={t("changeRole", { role: t(`role.${role}`) })} className={cx(badge, chevTrigger, "transition-colors hover:bg-active hover:text-ink aria-expanded:bg-active", className)}>
          {t(`role.${role}`)}
          <IconChevronDown size={16} className="shrink-0" />
        </button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={4} className="pop-in z-50 w-64 rounded-md bg-overlay p-1" {...stop}>
          {TEAMSPACE_ROLES.map((r) => (
            <DM.Item
              key={r}
              disabled={pending}
              onSelect={(e) => {
                e.preventDefault();
                pick(r);
              }}
              className="flex cursor-default gap-2 rounded-sm px-2.5 py-1.5 text-ink-2 outline-none data-[disabled]:opacity-60 data-[highlighted]:bg-hover data-[highlighted]:text-ink"
            >
              <span className="flex w-4 shrink-0 justify-center pt-0.5 text-accent-text">{r === role ? <IconCheck size={14} /> : null}</span>
              <span className="flex flex-col">
                <span className={cx("text-sm", r === role && "font-medium text-ink")}>{t(`role.${r}`)}</span>
                <span className="text-sm text-ink-3">{t(`roleHint.${r}`)}</span>
              </span>
            </DM.Item>
          ))}
          {error ? (
            <p role="alert" className="border-t border-line px-2.5 pt-2 pb-1.5 text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

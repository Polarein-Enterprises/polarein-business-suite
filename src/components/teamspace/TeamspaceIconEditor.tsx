"use client";

/* The teamspace icon in the /t/[id] header. Clicking it opens the IconPicker; the choice saves straight away. */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { updateTeamspace } from "@/server/actions";
import { IconPicker, type IconValue } from "@/components/ui/IconPicker";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconPlus } from "@/components/ui/icons";

/** `editable`: teamspace owners and organisation owners/admins; everyone else sees the icon only. */
export function TeamspaceIconEditor({ teamspaceId, emoji, url, editable = true }: { teamspaceId: string; emoji: string | null; url: string | null; editable?: boolean }) {
  const router = useRouter();
  const t = useTranslations("workspace.teamspace");
  const [value, setValue] = useState<IconValue>({ emoji, url });
  const [, start] = useTransition();
  if (!editable)
    return (
      <span className="grid size-10 shrink-0 place-items-center">
        <TeamspaceIcon emoji={emoji} url={url} size={28} fallback={null} />
      </span>
    );
  const save = (next: IconValue) => {
    const prev = value;
    setValue(next);
    start(async () => {
      const r = await updateTeamspace(teamspaceId, { iconEmoji: next.emoji, iconUrl: next.url });
      if (!r.ok) {
        setValue(prev);
        alert(r.error);
      } else router.refresh();
    });
  };
  const empty = !value.emoji && !value.url;
  return (
    <IconPicker
      value={value}
      onChange={save}
      trigger={
        <button type="button" aria-label={empty ? t("addIcon") : t("changeIcon")} className="grid size-10 shrink-0 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover">
          <TeamspaceIcon emoji={value.emoji} url={value.url} size={28} fallback={<IconPlus size={18} />} />
        </button>
      }
    />
  );
}

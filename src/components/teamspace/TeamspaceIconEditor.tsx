"use client";

/* The teamspace icon in the /t/[id] header. Clicking it opens the IconPicker; the choice saves straight away. */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { updateTeamspace } from "@/server/actions";
import { IconPicker, type IconValue } from "@/components/ui/IconPicker";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconPlus } from "@/components/ui/icons";

export function TeamspaceIconEditor({ teamspaceId, emoji, url }: { teamspaceId: string; emoji: string | null; url: string | null }) {
  const router = useRouter();
  const [value, setValue] = useState<IconValue>({ emoji, url });
  const [, start] = useTransition();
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
        <button type="button" aria-label={empty ? "Add icon" : "Change icon"} className="grid h-10 min-w-10 shrink-0 place-items-center rounded-md px-1 text-ink-3 hover:outline hover:outline-1 hover:outline-line-strong">
          <TeamspaceIcon emoji={value.emoji} url={value.url} size={32} wide fallback={<IconPlus size={18} />} />
        </button>
      }
    />
  );
}

"use client";

/* Teamspace settings row (7.5 GW-5): the teamspace's default Drive folder. Owners and organisation admins only (the server checks too). */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { DrivePicker } from "@/components/drive/DrivePicker";
import { clearDriveFolder, setTeamspaceDriveFolder } from "@/server/drive-folder-actions";

export function TeamspaceDriveFolder({ teamspaceId, name: initial }: { teamspaceId: string; name: string | null }) {
  const t = useTranslations("drive.teamspaceFolder");
  const [name, setName] = useState(initial);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const btn = "max-[767px]:h-11";
  return (
    // The picker's own forms (New folder) bubble through the portal into Edit details' form: stop them here.
    <div className="flex flex-col gap-1.5" onSubmit={(e) => e.stopPropagation()}>
      <span className="text-sm font-medium text-ink">{t("title")}</span>
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <ServiceLogo id="google_drive" size={16} decorative />
        <span className={name ? "min-w-0 flex-1 truncate text-base text-ink" : "min-w-0 flex-1 text-base text-ink-3"}>{name ?? t("notSet")}</span>
        <Button type="button" size="sm" variant="secondary" className={btn} disabled={pending} onClick={() => setOpen(true)}>
          {name ? t("change") : t("set")}
        </Button>
        {name ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={btn}
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await clearDriveFolder({ teamspaceId });
                if (!r.ok) return setError(r.error);
                setError(undefined);
                setName(null);
              })
            }
          >
            {t("clear")}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      <DrivePicker
        open={open}
        onOpenChange={setOpen}
        mode="folder"
        title={t("pickerTitle")}
        teamspaceId={teamspaceId}
        onPick={(p) =>
          start(async () => {
            const r = await setTeamspaceDriveFolder({ teamspaceId, folder: { id: p.id } });
            if (!r.ok) return setError(r.error);
            setError(undefined);
            setName(r.data?.name ?? p.name);
          })
        }
      />
    </div>
  );
}

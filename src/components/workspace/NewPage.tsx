"use client";

import { useTranslations } from "next-intl";
import { AddMenu } from "@/components/database/AddMenu";
import { Button } from "@/components/ui/Button";
import { IconPlus } from "@/components/ui/icons";

/** "New" in My pages: a private top-level page or table, opened once made. */
export function NewPage() {
  const t = useTranslations("workspace.home");
  return (
    <AddMenu
      teamspaceId={null}
      trigger={
        <Button size="sm" variant="ghost" className="-mr-2.5" icon={<IconPlus size={14} />}>
          {t("newButton")}
        </Button>
      }
    />
  );
}

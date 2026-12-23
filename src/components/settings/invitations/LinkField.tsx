"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useCopy } from "@/lib/use-copy";

/** The link itself stays visible, so it can be copied by hand when nothing can copy it. */
export function LinkField({ link, label }: { link: string; label: string }) {
  const copy = useCopy();
  const t = useTranslations("invitations.link");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Input readOnly value={link} aria-label={label} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1" />
      <Button className="max-[767px]:h-11" onClick={async () => setCopied(await copy(link))}>
        <span aria-live="polite">{copied ? t("copied") : t("copy")}</span>
      </Button>
    </div>
  );
}

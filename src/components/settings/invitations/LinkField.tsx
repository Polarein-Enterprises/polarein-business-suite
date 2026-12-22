"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

/** Copies when the browser allows it (not over plain http, and Safari may refuse after a wait). */
export const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

/** The link itself stays visible, so it can be copied by hand when the clipboard is refused. */
export function LinkField({ link, label }: { link: string; label: string }) {
  const t = useTranslations("invitations.link");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Input readOnly value={link} aria-label={label} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1" />
      <Button className="max-[767px]:h-11" onClick={async () => setCopied(await copyText(link))}>
        <span aria-live="polite">{copied ? t("copied") : t("copy")}</span>
      </Button>
    </div>
  );
}

"use client";

/* 7.7 SN-11: the lines of a field rename or delete dialog that name the API tokens reaching this table. */
import { useTranslations } from "next-intl";
import type { PropImpact } from "@/lib/prop-impact";

export function ApiTokenNotice({ impact }: { impact: PropImpact }) {
  const t = useTranslations("database.apiTokens");
  if (!impact.apiTokens?.length) return null;
  return (
    <>
      <li>{t("tokens", { names: impact.apiTokens.join(", ") })}</li>
      {impact.mcpWriters ? <li>{t("connectors", { count: impact.mcpWriters })}</li> : null}
    </>
  );
}

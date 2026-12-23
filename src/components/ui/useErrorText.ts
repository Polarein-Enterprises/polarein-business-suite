import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { errorText } from "@/lib/refusal";

/** errorText for a screen that has no sentence of its own for "it failed". */
export function useErrorText() {
  const t = useTranslations("common.refusal");
  return useCallback((e: unknown, fallback?: string) => errorText(e, fallback ?? t("failed")), [t]);
}

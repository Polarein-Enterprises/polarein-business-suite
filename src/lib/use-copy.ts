"use client";

import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { copyText } from "./copy";

/** copyText with the sentence to show when nothing can copy. Resolves true only when the text was copied. */
export function useCopy() {
  const t = useTranslations("common.copy");
  return useCallback((value: string) => copyText(value, t("byHand")), [t]);
}

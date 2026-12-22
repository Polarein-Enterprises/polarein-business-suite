/* 7.8: the translator and the person's formats the plain helpers of the meeting screens take. Without them they answer in English, as before. */
import { createTranslator, useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import type { UserLocale } from "@/lib/format";
import en from "../../../messages/en/meetings.json";

export type Tr = (key: string, values?: Record<string, string | number>) => string;
export type Words = { t: Tr; loc: UserLocale };
export const ENGLISH: Words = { t: createTranslator({ locale: "en", messages: en, namespace: "time" }) as Tr, loc: { language: "en" } };

export function useWords(): Words {
  const t = useTranslations("meetings.time");
  return { t, loc: useUserLocale() };
}

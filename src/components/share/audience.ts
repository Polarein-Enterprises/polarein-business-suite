/* 7.6 AC-16: who outside the firm can see a page, in words (AudienceBanner, the Drive dialogs). Pure, so it is tested alone. */
import type { useTranslations } from "next-intl";

export type Audience = { clients: { company: string; count: number }[]; groups: number; publicLink: boolean };

/** `t` is useTranslations("drive.audience"). */
type T = ReturnType<typeof useTranslations>;

/**
 * The sentence, or null when nothing outside the firm can see the page. "drive" is the line a dialog shows before a file leaves
 * the app for Drive. One whole message per case (audience.test.ts).
 */
export function audienceLine(t: T, s: Audience | null, where: "banner" | "drive" = "banner"): string | null {
  if (!s || (!s.clients.length && !s.publicLink)) return null;
  const who = s.clients.map((c) => t("company", { company: c.company, count: c.count })).join(", ");
  return t(`${where}.${!who ? "link" : s.publicLink ? "both" : "clients"}`, { who });
}

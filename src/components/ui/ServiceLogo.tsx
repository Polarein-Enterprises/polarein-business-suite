import { useTranslations } from "next-intl";
import { useId } from "react";
import { cx } from "./cx";
import { IconLink } from "./icons";
import { LOGOS } from "./serviceLogos";

/*
 * Every third-party service PBS shows is drawn here, never typed as text. Marks are the vendors' own (sources and
 * brand rules in docs/BRAND-ASSETS.md); single-colour marks follow the text colour so they read on light and dark.
 * Pass `decorative` when the service name is written next to it; otherwise the name is its accessible name and tooltip.
 */
export type ServiceId = keyof typeof LOGOS | "link" | "phone";
export type ServiceSize = 16 | 20 | 24 | 28;

/** Provider ids PBS stores (credentials, meetings, speech) to the logo that stands for them. */
export const SERVICE_FOR: Record<string, ServiceId> = { google: "google_meet", google_meet: "google_meet", teams: "teams", microsoft: "teams", zoom: "zoom", webex: "webex", jitsi: "jitsi", other: "link", anthropic: "anthropic", whisper: "openai" };
export const SERVICE_LABEL: Record<string, string> = { link: "Other link", phone: "Phone dial-in", ...Object.fromEntries(Object.entries(LOGOS).map(([k, v]) => [k, v.label])) };

export function ServiceLogo({ id, size = 20, decorative, label, className }: { id: ServiceId; size?: ServiceSize; decorative?: boolean; label?: string; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const t = useTranslations("common.serviceLogo");
  const name = label ?? (id === "link" ? t("otherLink") : id === "phone" ? t("phoneDialIn") : SERVICE_LABEL[id]);
  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": name, title: name };
  if (id === "link") return <IconLink size={size} className={cx("shrink-0 text-ink-2", className)} {...(decorative ? {} : { label: name })} />;
  if (id === "phone")
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className={cx("shrink-0 text-ink-2", className)} {...a11y}>
        <path d="M5.2 3h2.4l1.2 3.2-1.6 1.1a9 9 0 0 0 4.5 4.5l1.1-1.6 3.2 1.2v2.4c0 1-.8 1.8-1.8 1.8C8.6 15.6 4.4 11.4 3.4 4.8 3.4 3.8 4.2 3 5.2 3Z" />
      </svg>
    );
  const def = LOGOS[id];
  const [, , w, h] = def.viewBox.split(" ").map(Number);
  const height = w / h > 2 ? Math.round(size * 0.6) : size; // wordmarks sit lower so they don't dwarf the symbols
  const svg = def.svg.replace(/id="([^"]+)"/g, `id="${uid}$1"`).replace(/#([A-Za-z0-9_-]+)/g, (m, i) => (def.svg.includes(`id="${i}"`) ? `#${uid}${i}` : m));
  return <svg width={(height * w) / h} height={height} viewBox={def.viewBox} className={cx("shrink-0", className)} {...a11y} dangerouslySetInnerHTML={{ __html: svg }} />;
}

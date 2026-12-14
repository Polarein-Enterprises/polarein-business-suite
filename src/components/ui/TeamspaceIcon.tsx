/*
 * A teamspace's icon at a given size: uploaded image (whole image, never cropped; wide logos keep their shape), a default line icon
 * ("icon:<name>") or an emoji. Value scheme: src/lib/teamspace-icon.ts. Works in server and client components.
 */
import type { ReactNode } from "react";
import { parseTeamspaceIcon, type DefaultIcon } from "@/lib/teamspace-icon";
import { cx } from "./cx";
import { IconCalendar, IconFlag, IconLock, IconStar, IconUsers, type IconProps } from "./icons";

/** Same grid and stroke as icons.tsx: 20 × 20, 1.6, round caps and joins. */
function glyph(paths: ReactNode) {
  return function Glyph({ size = 16, ...rest }: IconProps) {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false" {...rest}>
        {paths}
      </svg>
    );
  };
}

export const DEFAULT_ICON_GLYPHS: Record<DefaultIcon, (p: IconProps) => ReactNode> = {
  briefcase: glyph(<><rect x="2.8" y="6.2" width="14.4" height="10" rx="1.6" /><path d="M7.2 6.2V4.8a1.2 1.2 0 0 1 1.2-1.2h3.2a1.2 1.2 0 0 1 1.2 1.2v1.4M2.8 10.6h14.4" /></>),
  rocket: glyph(<><path d="M10 2.8c2.6 1.6 3.9 4.2 3.9 7.4v3.2H6.1v-3.2c0-3.2 1.3-5.8 3.9-7.4z" /><path d="M6.1 11l-2 2.2v2.6l2-1.2M13.9 11l2 2.2v2.6l-2-1.2M8.4 16l1.6 1.6 1.6-1.6" /><circle cx="10" cy="8.2" r="1.4" /></>),
  compass: glyph(<><circle cx="10" cy="10" r="7.2" /><path d="M12.9 7.1l-1.6 4.2-4.2 1.6 1.6-4.2z" /></>),
  chart: glyph(<path d="M3.2 16.8h13.6M5.8 14V9.6M10 14V5.2M14.2 14V7.6" />),
  code: glyph(<path d="M7.2 6l-4 4 4 4M12.8 6l4 4-4 4M11.2 4.4l-2.4 11.2" />),
  design: glyph(<><path d="M10 17.2L5 9.4 10 2.8l5 6.6z" /><path d="M10 17.2v-5.6" /><circle cx="10" cy="10.2" r="1.3" /></>),
  megaphone: glyph(<path d="M3.2 8.2v3.6h2.6l7.4 3.8V4.4L5.8 8.2zM5.8 11.8l1 4h2l-.8-3.4M15.6 8a2.6 2.6 0 0 1 0 4" />),
  people: IconUsers,
  folder: glyph(<path d="M2.8 5.4a1.2 1.2 0 0 1 1.2-1.2h3.6l1.8 2h6.6a1.2 1.2 0 0 1 1.2 1.2v8a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2z" />),
  book: glyph(<path d="M4 4.2a1.4 1.4 0 0 1 1.4-1.4H16v12.4H5.4A1.4 1.4 0 0 0 4 16.6zM4 16.6A1.4 1.4 0 0 0 5.4 18H16v-2.8" />),
  calendar: IconCalendar,
  cart: glyph(<><path d="M2.6 3.4h2.2l1.8 9.2h8.6l1.6-6.4H5.6" /><circle cx="7.6" cy="15.8" r="1.1" /><circle cx="14" cy="15.8" r="1.1" /></>),
  shield: glyph(<path d="M10 2.6l6 2.2v4.6c0 3.8-2.6 6.6-6 8-3.4-1.4-6-4.2-6-8V4.8z" />),
  globe: glyph(<><circle cx="10" cy="10" r="7.2" /><path d="M2.8 10h14.4M10 2.8c2 2 3 4.4 3 7.2s-1 5.2-3 7.2c-2-2-3-4.4-3-7.2s1-5.2 3-7.2z" /></>),
  home: glyph(<path d="M3.2 9.2L10 3.4l6.8 5.8M5 7.8v8.8h10V7.8M8.4 16.6v-4.4h3.2v4.4" />),
  building: glyph(<path d="M4.2 17V3.6h8V17M12.2 7.6h3.6V17M2.8 17h14.4M7 6.4h2.4M7 9.4h2.4M7 12.4h2.4" />),
  bulb: glyph(<path d="M7.4 13.4c0-1.6-2.2-2.8-2.2-5.4a4.8 4.8 0 0 1 9.6 0c0 2.6-2.2 3.8-2.2 5.4zM7.8 15.6h4.4M8.6 17.6h2.8" />),
  target: glyph(<><circle cx="10" cy="10" r="7.2" /><circle cx="10" cy="10" r="4.2" /><circle cx="10" cy="10" r="1.2" /></>),
  flag: IconFlag,
  star: IconStar,
  heart: glyph(<path d="M10 16.4s-6.6-3.8-6.6-8.4a3.6 3.6 0 0 1 6.6-2 3.6 3.6 0 0 1 6.6 2c0 4.6-6.6 8.4-6.6 8.4z" />),
  bolt: glyph(<path d="M11.2 2.8L4.6 11.2h5l-1 6 6.8-8.6h-5z" />),
  gear: glyph(<><circle cx="10" cy="10" r="4.6" /><circle cx="10" cy="10" r="1.8" /><path d="M10 3v2.4M10 14.6V17M3 10h2.4M14.6 10H17M5 5l1.7 1.7M13.3 13.3L15 15M5 15l1.7-1.7M13.3 6.7L15 5" /></>),
  wrench: glyph(<path d="M12.6 3.2a3.8 3.8 0 0 0-4.4 5L3.4 13a1.8 1.8 0 0 0 2.6 2.6l4.8-4.8a3.8 3.8 0 0 0 5-4.4l-2.4 2.4-2.2-.4-.4-2.2z" />),
  mail: glyph(<><rect x="2.8" y="4.6" width="14.4" height="10.8" rx="1.4" /><path d="M3.4 5.4L10 10.6l6.6-5.2" /></>),
  chat: glyph(<path d="M3.2 5a1.4 1.4 0 0 1 1.4-1.4h10.8A1.4 1.4 0 0 1 16.8 5v7.2a1.4 1.4 0 0 1-1.4 1.4H8.4l-3.6 3v-3h-.2a1.4 1.4 0 0 1-1.4-1.4z" />),
  phone: glyph(<><rect x="5.6" y="2.6" width="8.8" height="14.8" rx="1.6" /><path d="M9 14.6h2" /></>),
  camera: glyph(<><path d="M3 7a1.2 1.2 0 0 1 1.2-1.2h2.2l1.4-2h4.4l1.4 2h2.2A1.2 1.2 0 0 1 17 7v8a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 15z" /><circle cx="10" cy="10.8" r="2.8" /></>),
  music: glyph(<><path d="M7.6 14.6V4.4l8-1.6v10" /><circle cx="5.6" cy="14.6" r="2" /><circle cx="13.6" cy="12.8" r="2" /></>),
  box: glyph(<path d="M10 2.8l6.8 3.4v7.6L10 17.2l-6.8-3.4V6.2zM3.2 6.2L10 9.6l6.8-3.4M10 9.6v7.6" />),
  truck: glyph(<><path d="M2.8 5h9v8.6h-9zM11.8 8.2h3l2.4 2.8v2.6h-5.4" /><circle cx="6" cy="14.6" r="1.5" /><circle cx="14.4" cy="14.6" r="1.5" /></>),
  money: glyph(<><circle cx="10" cy="10" r="7.2" /><path d="M12.4 7.4c-.4-.8-1.3-1.2-2.4-1.2-1.4 0-2.4.7-2.4 1.8 0 2.6 4.8 1.4 4.8 4 0 1.1-1 1.8-2.4 1.8-1.1 0-2-.4-2.4-1.2M10 4.8v1.4M10 13.8v1.4" /></>),
  leaf: glyph(<path d="M4.4 15.6C4 9 7.6 4.4 16 4c.4 8.4-4.2 12-10.8 11.6zM4.4 15.6l6.4-6.4" />),
  flask: glyph(<path d="M7.8 2.8h4.4M8.6 2.8v5L4 15.4a1.2 1.2 0 0 0 1 1.8h10a1.2 1.2 0 0 0 1-1.8l-4.6-7.6v-5M6 12.2h8" />),
  coffee: glyph(<path d="M3.6 7.4h10v5.2a3.8 3.8 0 0 1-3.8 3.8H7.4a3.8 3.8 0 0 1-3.8-3.8zM13.6 8.6h1.2a2 2 0 0 1 0 4h-1.2M6.6 2.8v2M9.6 2.8v2" />),
  trophy: glyph(<path d="M6.2 3.2h7.6v4.4a3.8 3.8 0 0 1-7.6 0zM6.2 5H3.6v1a3 3 0 0 0 2.8 3M13.8 5h2.6v1a3 3 0 0 1-2.8 3M10 11.4v3M6.8 16.8h6.4M7.8 16.8l.6-2.4h3.2l.6 2.4" />),
  pin: glyph(<><path d="M10 17.4s-5.4-5.2-5.4-9.2a5.4 5.4 0 0 1 10.8 0c0 4-5.4 9.2-5.4 9.2z" /><circle cx="10" cy="8.2" r="2" /></>),
  cloud: glyph(<path d="M5.8 15.4a3.4 3.4 0 0 1-.4-6.8 4.8 4.8 0 0 1 9.2.8 3 3 0 0 1-.2 6z" />),
  database: glyph(<><ellipse cx="10" cy="5" rx="6" ry="2.2" /><path d="M4 5v10c0 1.2 2.7 2.2 6 2.2s6-1 6-2.2V5M4 10c0 1.2 2.7 2.2 6 2.2s6-1 6-2.2" /></>),
  grid: glyph(<><rect x="3.2" y="3.2" width="5.6" height="5.6" rx="1" /><rect x="11.2" y="3.2" width="5.6" height="5.6" rx="1" /><rect x="3.2" y="11.2" width="5.6" height="5.6" rx="1" /><rect x="11.2" y="11.2" width="5.6" height="5.6" rx="1" /></>),
  cap: glyph(<path d="M2.6 7.6L10 4l7.4 3.6L10 11.2zM5.6 9.2v4c1.2 1.2 2.6 1.8 4.4 1.8s3.2-.6 4.4-1.8v-4M17.4 7.6V12" />),
  clipboard: glyph(<><path d="M7.4 4H5.2A1.2 1.2 0 0 0 4 5.2v11a1.2 1.2 0 0 0 1.2 1.2h9.6a1.2 1.2 0 0 0 1.2-1.2v-11A1.2 1.2 0 0 0 14.8 4h-2.2M7.2 9.6h5.6M7.2 12.8h4" /><rect x="7.4" y="2.6" width="5.2" height="2.8" rx=".8" /></>),
  layers: glyph(<path d="M10 3l7.2 3.8L10 10.6 2.8 6.8zM2.8 10.2L10 14l7.2-3.8M2.8 13.6L10 17.4l7.2-3.8" />),
  lock: IconLock,
};

export function TeamspaceIcon({ emoji, url, size = 16, fallback = null, className, wide = false }: { emoji: string | null | undefined; url?: string | null; size?: number; fallback?: ReactNode; className?: string; wide?: boolean }) {
  const v = parseTeamspaceIcon(emoji, url);
  if (!v) return <>{fallback}</>;
  const box = cx("inline-flex shrink-0 items-center justify-center leading-none", className);
  if (v.kind === "image")
    // Whole image, never cropped, on a light tile (most logos are drawn for white and vanish on the black canvas).
    // Square in compact slots (sidebar, lists, menus); `wide` lets a wordmark keep its shape, up to 4x, in headers.
    return (
      <span className={cx("inline-flex shrink-0 items-center justify-center overflow-hidden bg-white", className)} style={{ height: size, width: wide ? "auto" : size, padding: Math.max(1, Math.round(size * 0.1)), borderRadius: Math.max(3, Math.round(size * 0.2)) }}>
        <img src={v.url} alt="" className={wide ? "h-full w-auto object-contain" : "size-full object-contain"} style={wide ? { maxWidth: size * 4 } : undefined} />
      </span>
    );
  if (v.kind === "icon") {
    const Glyph = DEFAULT_ICON_GLYPHS[v.name];
    return (
      <span className={cx(box, "text-ink-2")} style={{ width: size, height: size }}>
        <Glyph size={size} />
      </span>
    );
  }
  return (
    <span className={box} style={{ width: size, height: size, fontSize: Math.round(size * 0.9) }}>
      {v.emoji}
    </span>
  );
}

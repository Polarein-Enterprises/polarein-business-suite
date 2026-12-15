/* Just enough User-Agent parsing for Settings ▸ Sessions and devices. No dependency; unknown strings read "Unknown". */

export type Device = { browser: string; os: string; kind: "desktop" | "phone" | "tablet" };

const BROWSERS: [RegExp, string][] = [
  [/Edg(?:e|A|iOS)?\/(\d+)/, "Edge"],
  [/OPR\/(\d+)|Opera/, "Opera"],
  [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
  [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
  [/Version\/(\d+).*Safari/, "Safari"],
];
const OSES: [RegExp, string][] = [
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

export function parseUserAgent(ua: string | null | undefined): Device {
  const s = ua ?? "";
  const browser = BROWSERS.find(([re]) => re.test(s))?.[1] ?? "Unknown browser";
  const os = OSES.find(([re]) => re.test(s))?.[1] ?? "Unknown OS";
  const kind = /iPad|Tablet/.test(s) || (/Android/.test(s) && !/Mobile/.test(s)) ? "tablet" : /iPhone|iPod|Mobile/.test(s) ? "phone" : "desktop";
  return { browser, os, kind };
}

/** "192.168.1.20" -> "192.168.x.x"; IPv6 keeps its first two groups. Null for anything that isn't an address. */
export function maskIp(ip: string | null | undefined): string | null {
  const s = ip?.trim().replace(/^::ffff:/i, "") ?? "";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return s.split(".").slice(0, 2).join(".") + ".x.x";
  if (/^[0-9a-f:]+$/i.test(s) && s.includes(":")) return s.split(":").slice(0, 2).join(":") + ":x:x";
  return null;
}

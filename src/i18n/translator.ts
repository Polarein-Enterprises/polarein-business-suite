/* 7.8 GP-14: messages from disk, and a translator for code outside React and Next (server/*.ts under tsx, mail). No "server-only". */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import { AREA_NAME, DEFAULT_LOCALE, LOCALE_CODE, pickLocale } from "./config";

type Messages = { [key: string]: string | Messages };

export const messagesRoot = () => join(/* turbopackIgnore: true */ process.cwd(), "messages");

export type Language = { code: string; name: string; nativeName: string; dir: "ltr" | "rtl" };

/** Every folder of messages/ with a _meta.json: adding a language needs no code. */
export function listLanguages(root = messagesRoot()): Language[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && LOCALE_CODE.test(d.name) && existsSync(join(root, d.name, "_meta.json")))
    .map((d) => ({ ...(JSON.parse(readFileSync(join(root, d.name, "_meta.json"), "utf8")) as Omit<Language, "code">), code: d.name }));
}

const files = new Map<string, Messages>();
/** Kept in memory in production, where the files only change with a release. */
function read(file: string): Messages {
  const kept = files.get(file);
  if (kept) return kept;
  const messages = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Messages) : {};
  if (process.env.NODE_ENV === "production") files.set(file, messages);
  return messages;
}

function merge(english: Messages, other: Messages): Messages {
  const out: Messages = { ...english };
  for (const [key, value] of Object.entries(other)) {
    const base = english[key];
    if (typeof base === "object" && typeof value === "object") out[key] = merge(base, value);
    else if (typeof base !== "object" && typeof value === "string" && value) out[key] = value;
  }
  return out;
}

/** {area: messages} for one language, English filling every gap. No `areas` = all of them (server side only). */
export function loadMessages(locale: string, areas?: string[], root = messagesRoot()): Messages {
  const names = areas ?? readdirSync(join(root, DEFAULT_LOCALE)).filter((f) => f.endsWith(".json") && f !== "_meta.json").map((f) => f.slice(0, -5));
  return Object.fromEntries(
    names.filter((a) => AREA_NAME.test(a)).map((area) => {
      const english = read(join(root, DEFAULT_LOCALE, `${area}.json`));
      return [area, locale === DEFAULT_LOCALE || !LOCALE_CODE.test(locale) ? english : merge(english, read(join(root, locale, `${area}.json`)))];
    }),
  );
}

/** `namespace` starts with the area: "mail" or "mail.digest". `locale` may be any stored value; unknown means English. */
export function translator(locale: unknown, namespace: string, root = messagesRoot()) {
  const code = pickLocale(listLanguages(root).map((l) => l.code), locale);
  return createTranslator<Record<string, any>, never>({ locale: code, messages: loadMessages(code, [namespace.split(".")[0]!], root), namespace: namespace as never });
}

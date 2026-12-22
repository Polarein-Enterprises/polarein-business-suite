/*
 * 7.8 GP-14: language files. No locale in any address. Order: the person's language, the workspace's, English; a message a
 * language lacks is shown in English.
 *
 * TEST     outside production the language list also has en-XA, long accented English made from messages/en (./translator).
 * FILES    messages/<language>/<area>.json, one per part of the app (common, database, editor, meetings, calendar, shell,
 *          settings, mail, …) and _meta.json. Text of src/components/ui goes in common.
 * KEYS     <area>.<screen or component>.<element> in camelCase ("settings.profile.save"). The file name is the area, so the
 *          file starts at the screen: {"profile": {"save": "Save"}}. No dots inside a key. Name what it is, not what it says.
 * USE      client: const t = useTranslations("settings.profile"); server component: await getTranslations(...);
 *          collab process and mail: translator(locale, "mail.digest") from ./translator. Always `const t = …` and t("key"),
 *          so `pnpm i18n:check` can follow it (t(`status.${s}`) is fine).
 * AREAS    Everything under src/app/(app) already has every area but SERVER_AREAS, and the person's formats (./AppProviders): declare
 *          nothing there. Screens outside it (login, setup, welcome, invite, /s, /f, print) name what their client components use:
 *          <NextIntlClientProvider messages={await areaMessages("database", "editor")}>   (areaMessages: ./request)
 *          A nested provider replaces the outer messages. Server components need nothing.
 * VALUES   "Hello {name}". Values are inserted as text, never read as markup or as message syntax. Pass dates, times and
 *          numbers already formatted (src/lib/format.ts, with useUserLocale() from ./user-locale or getUserLocale() from ./request); no {d, date} or {n, number}. In HTML mail escapeHtml the result.
 * PLURALS  "{count, plural, one {{count} row} other {{count} rows}}". Write {count}, not #: # adds grouping ("1,000").
 * RICH     "Read <link>the guide</link>, it is <b>short</b>", then
 *          t.rich("key", { link: (c) => <a href="…">{c}</a>, b: (c) => <b>{c}</b> }). Tags: b i em strong code kbd link
 *          link1 link2…, without attributes; addresses stay in code. A literal { } or < before a letter is quoted: '{' '<'a>.
 * GOLDEN   englishForms(message) (scripts/i18n-check.ts) gives every literal form of a message as messages/inventory.json
 *          writes them ({} for a value, the pieces around tags and values). Every inventory string of a moved file must be in
 *          the union of englishForms over its area:
 *          assert.ok(inventory[file].every((s) => forms.has(s.replace(/\{[^{}]*\}/g, "{}"))))
 */
export const DEFAULT_LOCALE = "en";
/** Areas every screen gets. */
export const SHARED_AREAS = ["common"];
/** Never sent to a browser: text made on the server. */
export const SERVER_AREAS = ["server", "mail"];
export const LOCALE_CODE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;
export const AREA_NAME = /^[a-z][a-zA-Z0-9-]*$/;
export const RICH_TAG = /^(b|i|em|strong|code|kbd|link\d*)$/;

/** The person's language, else the workspace's, else English. Anything that isn't a shipped language is ignored. */
export function pickLocale(available: string[], person?: unknown, workspace?: unknown): string {
  return [person, workspace].find((l): l is string => typeof l === "string" && available.includes(l)) ?? DEFAULT_LOCALE;
}

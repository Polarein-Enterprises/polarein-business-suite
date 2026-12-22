/* 7.8 GP-14: `tsx scripts/i18n-add.ts hi` creates messages/hi/ with the English text to translate. Never overwrites. */
import { cpSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, LOCALE_CODE } from "../src/i18n/config";

export function addLanguage(code: string, root = process.cwd()): string {
  if (!LOCALE_CODE.test(code)) throw new Error(`"${code}" is not a language code like hi or pt-BR`);
  const dir = join(root, "messages", code);
  if (existsSync(dir)) throw new Error(`messages/${code} already exists`);
  const nameIn = (locale: string) => new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  const locale = new Intl.Locale(code) as Intl.Locale & { textInfo?: { direction: string }; getTextInfo?: () => { direction: string } };
  cpSync(join(root, "messages", DEFAULT_LOCALE), dir, { recursive: true });
  const meta = { name: nameIn(DEFAULT_LOCALE), nativeName: nameIn(code), dir: (locale.getTextInfo?.() ?? locale.textInfo)?.direction ?? "ltr" };
  writeFileSync(join(dir, "_meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  return dir;
}

if (process.argv[1]?.endsWith("i18n-add.ts")) {
  try {
    console.log(`created ${addLanguage(process.argv[2] ?? "")}: translate the files, then run i18n:check`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}

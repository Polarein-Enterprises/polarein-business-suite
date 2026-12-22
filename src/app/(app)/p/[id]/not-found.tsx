import { useTranslations } from "next-intl";
export default function NotFound() {
  const t = useTranslations("page.notFound");
  return (
    <main className="mx-auto flex w-full max-w-[460px] flex-col gap-2 px-4 py-20">
      <h1 className="text-xl font-semibold text-ink">{t("title")}</h1>
      <p className="text-base text-ink-2">{t("note")}</p>
    </main>
  );
}

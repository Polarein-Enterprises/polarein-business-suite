import { useTranslations } from "next-intl";

// AC-12: every failure (unknown, expired, revoked, in Trash, links off, too many requests) is this one page, status 404.
export default function LinkNotWorking() {
  const t = useTranslations("public.notFound");
  return (
    <main className="grid min-h-dvh place-items-center bg-canvas p-6 text-ink">
      <div className="flex max-w-sm flex-col gap-2 text-center">
        <h1 className="text-lg font-semibold">{t("title")}</h1>
        <p className="text-base text-ink-2">{t("body")}</p>
      </div>
    </main>
  );
}

import { getTranslations } from "next-intl/server";
import { TemplatesView } from "@/components/templates/TemplatesView";
import { listAllTemplates } from "@/server/templates";

export async function generateMetadata() {
  const t = await getTranslations("workspace.templatesPage");
  return { title: t("title") };
}

export default async function TemplatesPage() {
  const rows = await listAllTemplates();
  const t = await getTranslations("workspace.templatesPage");
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex items-baseline gap-3">
        <h1 className="text-title font-semibold">{t("title")}</h1>
        <span className="num text-sm text-ink-3">{t("saved", { count: rows.filter((r) => !r.builtin).length })}</span>
      </div>
      <TemplatesView rows={rows} />
    </div>
  );
}

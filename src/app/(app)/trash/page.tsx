import { getTranslations } from "next-intl/server";
import { listTrash } from "@/server/pages";
import { getCurrentUser } from "@/server/session";
import { TrashList } from "./TrashList";

export async function generateMetadata() {
  const t = await getTranslations("workspace.trash");
  return { title: t("title") };
}

export default async function TrashPage() {
  const rows = await listTrash(await getCurrentUser());
  const t = await getTranslations("workspace.trash");
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="text-title font-semibold">{t("title")}</h1>
      {rows.length ? <TrashList rows={rows.map((r) => ({ ...r, deletedAt: r.deletedAt!.toISOString() }))} /> : <p className="text-base text-ink-3">{t("empty")}</p>}
    </div>
  );
}

import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { SearchPage } from "@/components/search/SearchPage";

export async function generateMetadata() {
  const t = await getTranslations("workspace.searchPage");
  return { title: t("title") };
}

export default function Page() {
  return (
    <Suspense>
      <SearchPage />
    </Suspense>
  );
}

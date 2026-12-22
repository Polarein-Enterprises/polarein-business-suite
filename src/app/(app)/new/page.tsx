import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { NewItem } from "@/components/workspace/NewItem";

export async function generateMetadata() {
  const t = await getTranslations("workspace.newItem");
  return { title: t("pageTitle") };
}

/* The sidebar's "+": nothing is fetched here, so the chooser shows at once; nothing exists until a kind is picked. */
export default function NewPage() {
  return (
    <Suspense>
      <NewItem />
    </Suspense>
  );
}

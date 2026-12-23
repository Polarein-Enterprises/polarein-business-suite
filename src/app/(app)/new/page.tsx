import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { NewItem } from "@/components/workspace/NewItem";
import { getCurrentUser } from "@/server/session";

export async function generateMetadata() {
  const t = await getTranslations("workspace.newItem");
  return { title: t("pageTitle") };
}

/* The sidebar's "+": only who is asking is read here, so the chooser shows at once; nothing exists until a kind is picked. */
export default async function NewPage() {
  // Clients can't make anything, so they aren't offered the chooser.
  if ((await getCurrentUser()).role === "guest") redirect("/");
  return (
    <Suspense>
      <NewItem />
    </Suspense>
  );
}

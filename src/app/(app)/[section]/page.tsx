import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/Button";

/** Areas in the navigation that aren't built yet (none left: Calendar and My day have their own routes since 7.4). Inbox and Meetings have their own routes. */
const SECTIONS: Record<string, string> = {};

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(SECTIONS).map((section) => ({ section }));
}

export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const title = SECTIONS[(await params).section];
  if (!title) notFound();
  const t = await getTranslations("workspace.section");
  return (
    <div className="flex max-w-2xl flex-col items-start gap-2">
      <h1 className="text-title font-semibold">{title}</h1>
      <p className="text-base text-ink-3">{t("notBuilt", { title })}</p>
      <Button asChild variant="primary" size="sm" className="mt-2">
        <Link href="/">{t("back")}</Link>
      </Button>
    </div>
  );
}

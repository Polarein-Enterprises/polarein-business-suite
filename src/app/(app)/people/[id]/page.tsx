import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PersonDetails } from "@/components/people/PersonPanel";
import { getPersonProfile } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

/** Guests don't get People pages (spec §2.2); the person card in a teamspace still opens for them, without emails. */
const load = async (id: string) => {
  const me = await getCurrentUser();
  return /^[0-9a-f-]{36}$/.test(id) && me.role !== "guest" ? getPersonProfile(me, id) : null;
};

/** One person's profile: the same card as PersonPanel, full width. Roles are edited from a teamspace. */
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const data = await load((await params).id);
  if (!data) notFound();
  const t = await getTranslations("workspace.person");
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <nav aria-label={t("breadcrumb")} className="flex min-w-0 items-center gap-1 text-sm text-ink-3">
        <Link href="/people" className="rounded-xs px-1 transition-colors hover:bg-hover hover:text-ink">
          {t("people")}
        </Link>
        <span className="text-ink-4">/</span>
        <span aria-current="page" className="truncate text-ink">
          {data.person.name}
        </span>
      </nav>
      <PersonDetails data={data} />
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const data = await load((await params).id).catch(() => null);
  const t = await getTranslations("workspace.person");
  return { title: data ? data.person.name : t("notFound") };
}

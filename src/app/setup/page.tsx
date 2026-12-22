/*
 * /setup (7.8 GP-3): the one-time wizard of a new server. A 404 once setup is over, and on every server that already had a
 * workspace (getSetupStatus decides). ?e=domain and ?e=taken come back from the Google callback.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import { SetupWizard } from "@/components/setup/SetupWizard";
import { LogoMark } from "@/components/ui/Logo";
import { areaMessages } from "@/i18n/request";
import { listLanguages } from "@/i18n/translator";
import { verifySetupCookie } from "@/lib/setup/token";
import { db, schema } from "@/server/db";
import { SETUP_COOKIE, SETUP_LANGUAGES, setupViewer } from "@/server/general/setup";
import { getEmailSettings } from "@/server/send-actions";
import { getCurrentUser } from "@/server/session";
import { getSetupStatus } from "@/server/setup-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("setup.page");
  return { title: t("title"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** Someone else claimed the server while this browser was in the wizard. Only a browser that had the code is told. */
async function beatenToIt() {
  const cookie = (await cookies()).get(SETUP_COOKIE)?.value;
  const { access, row } = await setupViewer(cookie, null);
  return access === "gone" && verifySetupCookie(process.env.APP_SECRET ?? "", cookie, row?.setupTokenHash ?? null, new Date());
}

async function afterClaimData() {
  const { workspaceId } = await getCurrentUser();
  const { teamspaces } = schema;
  const [email, spaces] = await Promise.all([
    getEmailSettings(),
    db.select({ id: teamspaces.id, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.workspaceId, workspaceId), isNull(teamspaces.archivedAt))).orderBy(asc(teamspaces.createdAt)),
  ]);
  return { email, teamspaces: spaces };
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh grid-cols-1 place-items-center bg-sidebar px-4 py-12 text-ink">
      <div className="flex w-full max-w-[440px] min-w-0 flex-col items-center gap-6">
        <LogoMark size={40} />
        {children}
      </div>
    </main>
  );
}

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ e?: string }> }) {
  const { e } = await searchParams;
  if (e === "taken" && (await beatenToIt())) {
    const t = await getTranslations("setup.taken");
    return (
      <Frame>
        <h1 className="text-title text-center font-semibold">{t("title")}</h1>
        <a href="/login" className="text-sm text-accent hover:underline">
          {t("signIn")}
        </a>
      </Frame>
    );
  }
  const view = await getSetupStatus();
  const after = view.view === "wizard" && view.status === "workspace_created" ? await afterClaimData() : null;
  const languages = listLanguages()
    .filter((l) => SETUP_LANGUAGES.includes(l.code))
    .map((l) => ({ code: l.code, name: l.nativeName }));
  return (
    <NextIntlClientProvider messages={await areaMessages("setup")}>
      <Frame>
        <SetupWizard view={view} languages={languages} after={after} wrongDomain={e === "domain"} />
      </Frame>
    </NextIntlClientProvider>
  );
}

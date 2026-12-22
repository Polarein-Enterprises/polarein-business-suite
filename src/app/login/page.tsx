/*
 * /login (7.0/7.6): Continue with Google, or with an email link. Public. ?t=<token> is an email link: it shows a
 * button that spends it, so a mail scanner opening the link can't. ?e= carries an error from the Google callback.
 * ?next= is a same-origin relative path to open after Google sign-in (safeNext). ?m= is a plain note after leaving or deleting your last organisation ("You've left Acme."), shown as text.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/components/auth/LoginForm";
import { LogoMark } from "@/components/ui/Logo";
import { areaMessages } from "@/i18n/request";
import { googleConfig } from "@/lib/auth";
import { safeNext } from "@/lib/safe-next";
import { sessionEmail } from "@/server/auth";
import { getPublicBranding } from "@/server/general/public-branding";
import { setupViewer } from "@/server/general/setup";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("login"))("signIn"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** ?e= codes from the Google callback, to their message. */
const ERRORS = { "no-workspace": "noWorkspace", removed: "removed", google: "googleFailed", "google-off": "googleOff" } as const;

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ t?: string; e?: string; m?: string; next?: string }> }) {
  const { t, e, m, next } = await searchParams;
  const back = safeNext(next); // ?next= is where to go after sign-in (a relative path only)
  // 7.8 GP-12: this server's one organisation, else null and the page is as before. A failed read never blocks sign-in.
  const brand = await getPublicBranding().catch(() => null);
  // 7.8 GP-3: a server with no workspace goes to setup, before the redirect below could bounce a leftover session.
  // The app needs no check of its own: nobody can be anyone there, so it already comes here.
  if (!brand && (await setupViewer(undefined, null).then((v) => v.access !== "gone", () => false))) redirect("/setup");
  if (!t && (await sessionEmail())) redirect(back ?? "/");
  const tr = await getTranslations("shell.login");
  const tl = await getTranslations("login");
  return (
    <main className="grid min-h-dvh place-items-center bg-sidebar px-4 py-12 text-ink">
      <div className="flex w-full max-w-[360px] flex-col items-center gap-8">
        <div className="flex flex-col items-center gap-4 text-center">
          {/* A data: URL (getPublicBranding): /api/files needs a signed-in person. */}
          {brand?.logo ? <img src={brand.logo} alt="" className="size-10 rounded-sm object-contain" /> : <LogoMark size={40} />}
          <div className="flex flex-col gap-1">
            <h1 className="text-title font-semibold break-words">{t ? tl("finishSigningIn") : brand ? tr("title", { name: brand.name }) : tl("signInToPbs")}</h1>
            <p className="text-sm text-ink-3">Polarein Business Suite</p>
          </div>
          {brand?.loginMessage ? <p className="text-sm break-words whitespace-pre-line text-ink-2">{brand.loginMessage}</p> : null}
        </div>
        {typeof m === "string" && m ? (
          <p role="status" className="w-full rounded-md bg-surface px-3 py-2 text-center text-sm text-ink-2">
            {m.slice(0, 160)}
          </p>
        ) : null}
        <NextIntlClientProvider messages={await areaMessages("login")}>
          <LoginForm next={back} google={Boolean(googleConfig())} linkToken={typeof t === "string" ? t : null} initialError={e && Object.hasOwn(ERRORS, e) ? tl(ERRORS[e as keyof typeof ERRORS]) : null} />
        </NextIntlClientProvider>
      </div>
    </main>
  );
}

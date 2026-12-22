/*
 * 7.8 GP-6: /invite/{token}, public and outside the app shell. An open invitation shows the organisation, the sender and
 * the masked address; every link that can't be used shows one message. Opening the page changes nothing. Signing in
 * uses the login page's own form. Headers (no-store, noindex, no-referrer) come from next.config.ts and the metadata.
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { LoginForm } from "@/components/auth/LoginForm";
import { LogoMark } from "@/components/ui/Logo";
import { areaMessages } from "@/i18n/request";
import { googleConfig } from "@/lib/auth";
import { getInvitationLanding } from "@/server/general/invitation-actions";
import { getSignedInEmail } from "@/server/session";
import { Enter, SwitchAccount } from "./InviteButtons";
import { myInvitation } from "./mine";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Invitation", robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };

function Frame({ title, detail, children }: { title: string; detail?: (string | null)[]; children?: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-sidebar px-4 py-12 text-ink">
      <div className="flex w-full max-w-[360px] flex-col items-center gap-8">
        <div className="flex flex-col items-center gap-4 text-center">
          <LogoMark size={40} />
          <div className="flex flex-col gap-1">
            <h1 className="text-title font-semibold break-words">{title}</h1>
            {detail?.map((line) => (line ? <p key={line} className="text-sm break-words text-ink-3">{line}</p> : null))}
          </div>
        </div>
        {children ? <div className="flex w-full flex-col gap-3 max-[767px]:[&_.btn]:h-11">{children}</div> : null}
      </div>
    </main>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getTranslations("invitations.landing");
  const [landing, email] = await Promise.all([getInvitationLanding(token), getSignedInEmail()]);
  if (landing.state === "slow_down") return <Frame title={t("slowDown")} />;
  const mine = email ? await myInvitation(token, email) : null;

  if (landing.state === "invalid") {
    // Signing in accepts the invitation, so the invited person comes back to a used link: take them in.
    if (mine?.status === "accepted")
      return (
        <Frame title={t("joined", { organisation: mine.organisation })}>
          <Enter label={t("open")} failed={t("failed")} workspaceId={mine.workspaceId} />
        </Frame>
      );
    return (
      <Frame title={t("invalid")} detail={[t("askAgain")]}>
        <a href="/" className="flex min-h-11 items-center justify-center text-sm text-ink-3 hover:text-ink">
          {t("goToApp")}
        </a>
      </Frame>
    );
  }

  const title = t("title", { organisation: landing.organisation });
  const sender = landing.inviter ? t("sender", { name: landing.inviter }) : null;
  if (!email)
    return (
      <Frame title={title} detail={[sender, t("address", { email: landing.email })]}>
        <NextIntlClientProvider messages={await areaMessages("login")}>
          <LoginForm next={`/invite/${token}`} google={Boolean(googleConfig())} linkToken={null} initialError={null} />
        </NextIntlClientProvider>
      </Frame>
    );
  return (
    <Frame title={title} detail={[sender, t("signedInAs", { email })]}>
      {mine ? (
        <Enter label={t("accept")} failed={t("failed")} token={token} />
      ) : (
        <p role="status" className="text-center text-sm text-ink-2">
          {t("otherAddress")}
        </p>
      )}
      <SwitchAccount label={t("switch")} token={token} />
    </Frame>
  );
}

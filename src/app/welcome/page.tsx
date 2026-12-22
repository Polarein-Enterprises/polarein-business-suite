import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { firstTeamspaceHref } from "@/components/welcome/first-teamspace";
import { WelcomeFlow } from "@/components/welcome/WelcomeFlow";
import { areaMessages } from "@/i18n/request";
import { getWelcome, getWelcomeTeamspaces } from "@/server/general/welcome-actions";
import { getCurrentUser } from "@/server/session";

export async function generateMetadata() {
  return { title: (await getTranslations("welcome.flow"))("title") };
}

/** 7.8 GP-8. Open while the flow is (a replay too, whatever the workspace switch says); otherwise Home. */
export default async function WelcomePage() {
  const user = await getCurrentUser();
  const welcome = await getWelcome();
  if (welcome.status !== "pending" && welcome.status !== "in_progress") redirect("/");
  // The tour runs over the real screens (WelcomeLayer in the app layout). welcomeDue() leaves this step alone, so no loop.
  if (welcome.step === "tour") redirect("/");
  const [teamspaces, home] = await Promise.all([getWelcomeTeamspaces(), firstTeamspaceHref(user.id)]);
  return (
    <NextIntlClientProvider messages={await areaMessages("welcome")}>
      <WelcomeFlow welcome={welcome} teamspaces={teamspaces} home={home} />
    </NextIntlClientProvider>
  );
}

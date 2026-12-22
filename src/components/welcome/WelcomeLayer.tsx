/* 7.8 GP-8: mounted once by the app layout. Nothing for people without a welcome row (everyone invited before 7.8, and guests). */
import { NextIntlClientProvider } from "next-intl";
import { areaMessages } from "@/i18n/request";
import { getWelcome } from "@/server/general/welcome-actions";
import { getCurrentUser } from "@/server/session";
import { Coach } from "./Coach";
import { firstTeamspaceHref } from "./first-teamspace";

export async function WelcomeLayer() {
  const w = await getWelcome();
  const tour = w.step === "tour" && (w.status === "pending" || w.status === "in_progress");
  if (!tour && !w.tips.show) return null;
  const home = tour ? await firstTeamspaceHref((await getCurrentUser()).id) : "/";
  return (
    <NextIntlClientProvider messages={await areaMessages("welcome")}>
      <Coach tour={tour} tips={w.tips.show} dismissed={w.tips.dismissed} home={home} />
    </NextIntlClientProvider>
  );
}

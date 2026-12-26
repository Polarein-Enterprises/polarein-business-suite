/* The marketing page (docs/site/PLAN.md). Public: it reads no data and says nothing about the organisations on this server. */
import type { Metadata } from "next";
import { Host_Grotesk } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { Site } from "@/components/site/Site";
import { areaMessages } from "@/i18n/request";
import "./product.css";

/** Host Grotesk, SIL Open Font License, one variable file. */
const host = Host_Grotesk({ subsets: ["latin", "latin-ext"], display: "swap", variable: "--font-site" });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("site.meta");
  const text = { title: t("title"), description: t("description") };
  return { title: { absolute: text.title }, description: text.description, openGraph: { ...text, type: "website" } };
}

/** PBS_DEMO_URL: where "Book a demo" goes. Anything but https or mailto is ignored, and the button is left out. */
function demoUrl() {
  const url = process.env.PBS_DEMO_URL?.trim() ?? "";
  return /^(https:\/\/|mailto:)\S+$/i.test(url) ? url : null;
}

export default async function ProductPage() {
  await connection(); // PBS_DEMO_URL is read when the page is asked for, not when it is built
  return (
    <NextIntlClientProvider messages={await areaMessages("site")}>
      <Site className={host.variable} demo={demoUrl()} />
    </NextIntlClientProvider>
  );
}

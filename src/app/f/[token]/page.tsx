/*
 * 7.2.11 Public form route (`/f/[token]`): shareable without sign-in, hidden from search engines.
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PublicFormClient } from "@/components/database/PublicFormClient";
import { areaMessages } from "@/i18n/request";
import { loadPublicForm } from "@/server/form-actions";

const ROBOTS = { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } };

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const form = await loadPublicForm((await params).token);
  const t = await getTranslations("public.form");
  return { title: form.state === "open" ? form.title : t("unavailable"), robots: ROBOTS, referrer: "no-referrer" };
}

export default async function PublicFormPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const form = await loadPublicForm(token);
  if (form.state === "missing") notFound();
  const t = await getTranslations("public.form");
  if (form.state !== "open") {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas p-6 text-ink">
        <div className="flex max-w-sm flex-col gap-2 text-center">
          <h1 className="text-lg font-semibold">{form.state === "closed" ? form.message : t("signInToAnswer")}</h1>
          {form.state === "signin" ? <a href="/login" className="text-base text-accent-text hover:underline">{t("signIn")}</a> : null}
        </div>
      </main>
    );
  }
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <div className="flex h-11 items-center justify-between gap-4 border-b border-line px-4 text-sm text-ink-3">
        <span className="min-w-0 truncate">{form.tableTitle || t("form")}</span>
        <span className="shrink-0">{t(`access.${form.access === "public" || form.access === "chosen" ? form.access : "members"}`)}</span>
      </div>
      <main className="mx-auto w-full max-w-[640px] px-4 pt-10 pb-24 sm:px-6 sm:pt-16">
        <NextIntlClientProvider messages={await areaMessages("database")}>
          <PublicFormClient {...form} />
        </NextIntlClientProvider>
      </main>
    </div>
  );
}

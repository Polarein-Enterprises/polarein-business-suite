/*
 * 7.2.11 Public form route (`/f/[token]`): shareable without sign-in, hidden from search engines.
 */
import type { Metadata } from "next";
import { PublicFormClient } from "@/components/database/PublicFormClient";
import { loadPublicForm } from "@/server/form-actions";

const ROBOTS = { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } };

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const form = await loadPublicForm((await params).token);
  return { title: form ? form.title : "Form unavailable", robots: ROBOTS, referrer: "no-referrer" };
}

export default async function PublicFormPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const form = await loadPublicForm(token);
  if (!form) {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas p-6 text-ink">
        <div className="flex max-w-sm flex-col gap-2 text-center">
          <h1 className="text-lg font-semibold">This form is unavailable</h1>
          <p className="text-base text-ink-2">It may have been closed or the link is invalid.</p>
        </div>
      </main>
    );
  }
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <div className="flex h-11 items-center justify-between gap-4 border-b border-line px-4 text-sm text-ink-3">
        <span className="min-w-0 truncate">{form.tableTitle || "Form"}</span>
        <span className="shrink-0">Anyone with the link</span>
      </div>
      <main className="mx-auto w-full max-w-[640px] px-4 pt-10 pb-24 sm:px-6 sm:pt-16">
        <PublicFormClient {...form} />
      </main>
    </div>
  );
}

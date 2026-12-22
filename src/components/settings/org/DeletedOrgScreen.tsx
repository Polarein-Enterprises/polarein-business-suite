"use client";
/*
 * What an owner sees on opening an organisation pending deletion (docs/org-settings-spec.md §2.6), instead of the app:
 * "{org} will be deleted on {date}." with Cancel deletion. Other organisations and Log out are a click away.
 */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { signOut, switchWorkspace } from "@/server/auth-actions";
import { cancelOrganisationDeletion } from "@/server/org-lifecycle-actions";
import { OrgMark, type Account } from "@/components/shell/WorkspaceMenu";
import { Button } from "@/components/ui/Button";

export function DeletedOrgScreen({ name, deletesOn, account }: { name: string; deletesOn: string; account: Account }) {
  const t = useTranslations("settings.org_deleted");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const current = account.workspaces.find((w) => w.id === account.currentId);
  const others = account.workspaces.filter((w) => w.id !== account.currentId && !w.deletesOn);
  const act = (p: () => Promise<{ ok: boolean; error?: string }>, home = false) =>
    start(async () => {
      const r = await p();
      if (!r.ok) return setError(r.error ?? t("somethingWentWrong"));
      if (home) router.push("/");
      router.refresh();
    });

  return (
    <main className="grid min-h-dvh place-items-center bg-sidebar px-4 py-12 text-ink">
      <div className="flex w-full max-w-[400px] flex-col items-center gap-6 text-center">
        <OrgMark name={name} logoUrl={current?.logoUrl} icon={current?.icon} size={40} />
        <div className="flex flex-col gap-2">
          <h1 className="text-title font-semibold">
            {t("willBeDeletedOn", { name, date: deletesOn })}
          </h1>
          <p className="text-sm text-ink-3">{t("nobodyElseCanOpen")}</p>
        </div>
        <Button variant="primary" size="lg" disabled={pending} onClick={() => act(cancelOrganisationDeletion)}>
          {pending ? t("working") : t("cancelDeletion")}
        </Button>
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-center gap-2 border-t border-line pt-6">
          {others.map((w) => (
            <Button key={w.id} disabled={pending} onClick={() => act(() => switchWorkspace(w.id), true)}>
              <OrgMark name={w.name} logoUrl={w.logoUrl} icon={w.icon} size={16} /> {t("goTo", { name: w.name })}
            </Button>
          ))}
          <Button variant="ghost" disabled={pending} onClick={() => start(() => signOut())}>
            {t("logOut")}
          </Button>
        </div>
      </div>
    </main>
  );
}

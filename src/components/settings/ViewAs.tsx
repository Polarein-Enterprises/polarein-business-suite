"use client";

/* Dev-only "View as" (src/server/dev-actions.ts): the Settings picker and the "Viewing as" pill. Offline copies are per person (src/lib/offline-cleanup.ts), so switching deletes none. */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { setViewAs } from "@/server/dev-actions";

export function ViewAsPicker({ people, current }: { people: { id: string; name: string; email: string }[]; current: string | null }) {
  const t = useTranslations("settings.viewAs");
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="settings-view-as" className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id="settings-view-as" className="text-md font-semibold text-ink">
          {t("viewAsDevelopmentOnly")}
        </h2>
        <p className="text-sm text-ink-3">{t("actAsAnotherPerson")}</p>
      </div>
      <select
        aria-label={t("viewAs")}
        disabled={pending}
        value={current ?? ""}
        onChange={(e) => start(async () => void (await setViewAs(e.target.value || null), router.refresh()))}
        className={cx(fieldClass, "border-line-input h-11 max-w-80 px-2 text-base min-[768px]:h-8")}
      >
        <option value="">{t("myselfPbsDevUser")}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} · {p.email}
          </option>
        ))}
      </select>
    </section>
  );
}

export function ViewingAsPill({ name }: { name: string }) {
  const t = useTranslations("settings.viewAs");
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div role="status" className="fixed top-2 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-overlay py-1 pr-1 pl-3 text-sm text-ink-2 shadow-md">
      <span>
        {t("viewingAs")} <span className="font-medium text-ink">{name}</span>
      </span>
      <button
        type="button"
        disabled={pending}
        className="h-6 rounded-full px-2 font-medium text-accent-text transition-colors hover:bg-hover disabled:opacity-50"
        onClick={() => start(async () => void (await setViewAs(null), router.refresh()))}
      >
        {t("stop")}
      </button>
    </div>
  );
}

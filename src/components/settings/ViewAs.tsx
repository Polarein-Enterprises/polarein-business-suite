"use client";

/* Dev-only "View as" (src/server/dev-actions.ts): the Settings picker and the "Viewing as" pill. */
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { setViewAs } from "@/server/dev-actions";
import { clearAllOfflineDocs } from "@/lib/offline-cleanup";

export function ViewAsPicker({ people, current }: { people: { id: string; name: string; email: string }[]; current: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="settings-view-as" className="flex max-w-5xl flex-col gap-2 border-t border-line pt-6">
      <h2 id="settings-view-as" className="text-md font-semibold">
        View as (development only)
      </h2>
      <p className="text-sm text-ink-3">Act as another person to test sharing and access levels. There is no sign-in yet; this is off in production.</p>
      <select
        aria-label="View as"
        disabled={pending}
        value={current ?? ""}
        onChange={(e) => start(async () => void (await clearAllOfflineDocs(), await setViewAs(e.target.value || null), router.refresh()))}
        className={cx(fieldClass, "border-line-input h-8 w-80 px-2 text-base")}
      >
        <option value="">Myself (PBS_DEV_USER_EMAIL)</option>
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
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div role="status" className="fixed top-2 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-ink bg-canvas px-3 py-1 text-sm">
      <span>
        Viewing as <span className="font-semibold">{name}</span>
      </span>
      <button type="button" disabled={pending} className="text-ink-2 underline hover:text-ink" onClick={() => start(async () => void (await clearAllOfflineDocs(), await setViewAs(null), router.refresh()))}>
        Stop
      </button>
    </div>
  );
}

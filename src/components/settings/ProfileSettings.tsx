"use client";

/* Settings ▸ Profile (the account menu's Profile): name and job title. The avatar is your initials. */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { updateProfile } from "@/server/settings-actions";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";

export function ProfileSettings({ name, jobTitle, email }: { name: string; jobTitle: string; email: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  return (
    <section id="profile" aria-labelledby="settings-profile" className="flex max-w-[calc(180px+42rem)] scroll-mt-10 flex-col gap-6 border-t border-line pt-6 min-[900px]:pl-[180px]">
      <div className="flex items-center gap-3">
        <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-soft text-md font-semibold text-accent uppercase">
          {name
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0])
            .join("")}
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="settings-profile" className="text-md font-semibold text-ink">
            Profile
          </h2>
          <p className="truncate text-sm text-ink-3">How you appear to people in this workspace. Signed in as {email}.</p>
        </div>
      </div>
      <form
        className="flex max-w-md flex-col gap-4"
        onChange={() => setSaved(false)}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          start(async () => {
            const r = await updateProfile({ name: f.get("name"), jobTitle: f.get("jobTitle") });
            setError(r.ok ? undefined : r.error);
            setSaved(r.ok);
            if (r.ok) router.refresh();
          });
        }}
      >
        <Field label="Name" error={error}>
          {(p) => <Input {...p} name="name" defaultValue={name} required maxLength={80} autoComplete="name" />}
        </Field>
        <Field label="Job title">
          {(p) => <Input {...p} name="jobTitle" defaultValue={jobTitle} maxLength={80} autoComplete="organization-title" />}
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
          {saved ? <span role="status" className="text-sm text-ink-3">Saved</span> : null}
        </div>
      </form>
    </section>
  );
}

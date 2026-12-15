"use client";

/*
 * Settings ▸ Account details (docs/org-settings-spec.md §2.3): photo, preferred name and job title (saved on blur or
 * Enter, with a quiet "Saved") and the sign-in email (read-only). Devices live in Sessions and devices.
 */
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { initialsOf } from "@/lib/avatar";
import { uploadFile } from "@/lib/upload-client";
import { setAvatar, updateProfile } from "@/server/settings-actions";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";

type Props = {
  name: string;
  jobTitle: string;
  email: string;
  avatarUrl?: string;
};

/** A photo, or the initials on the accent tint. */
export function Avatar({ name, url, size = 44 }: { name: string; url?: string; size?: number }) {
  return url ? (
    <img src={url} alt="" width={size} height={size} style={{ width: size, height: size }} className="shrink-0 rounded-full object-cover" />
  ) : (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className="grid shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-semibold text-accent"
    >
      {initialsOf(name)}
    </span>
  );
}

export function ProfileSettings({ name, jobTitle, email, avatarUrl }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Partial<Record<"name" | "jobTitle" | "photo", string>>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const values = useRef({ name, jobTitle });
  const file = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flash = (key: string) => {
    setSaved(key);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaved(null), 1500);
  };

  const save = (key: "name" | "jobTitle", value: string) => {
    if (value.trim() === values.current[key]) return;
    const next = { ...values.current, [key]: value.trim() };
    start(async () => {
      const r = await updateProfile(next);
      setErrors((e) => ({ ...e, [key]: r.ok ? undefined : r.error }));
      if (!r.ok) return;
      values.current = next;
      flash(key);
      router.refresh();
    });
  };

  const photo = (url: string | null) =>
    start(async () => {
      const r = await setAvatar(url);
      setErrors((e) => ({ ...e, photo: r.ok ? undefined : r.error }));
      if (r.ok) {
        flash("photo");
        router.refresh();
      }
    });

  const text = (key: "name" | "jobTitle", label: string, auto: string, initial: string, required = false) => (
    <Field label={label} error={errors[key]} hint={saved === key ? "Saved" : undefined}>
      {(p) => (
        <Input
          {...p}
          defaultValue={initial}
          required={required}
          maxLength={80}
          autoComplete={auto}
          onBlur={(e) => save(key, e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
    </Field>
  );

  return (
    <section aria-label="Account details" className="flex flex-col gap-8">
      <div className="flex items-center gap-4">
        <Avatar name={name} url={avatarUrl} size={56} />
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => file.current?.click()}>
              {avatarUrl ? "Change photo" : "Upload photo"}
            </Button>
            {avatarUrl ? (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => photo(null)}>
                Remove
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-ink-3" aria-live="polite">
            {errors.photo ? <span className="text-danger-ink">{errors.photo}</span> : saved === "photo" ? "Saved" : "PNG, JPEG or WebP, up to 2 MB."}
          </p>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={async (e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (!f) return;
              if (f.size > 2 * 1024 * 1024)
                return setErrors((x) => ({
                  ...x,
                  photo: "Photos can be up to 2 MB.",
                }));
              try {
                photo(await uploadFile(f));
              } catch (err) {
                setErrors((x) => ({
                  ...x,
                  photo: err instanceof Error ? err.message : "Couldn't upload the photo.",
                }));
              }
            }}
          />
        </div>
      </div>

      <div className="flex max-w-md flex-col gap-4">
        {text("name", "Preferred name", "name", name, true)}
        {text("jobTitle", "Job title", "organization-title", jobTitle)}
        <Field label="Email" hint="Changing your email comes with sign-in, which is coming later.">
          {(p) => <Input {...p} value={email} readOnly className="text-ink-3" />}
        </Field>
      </div>
    </section>
  );
}

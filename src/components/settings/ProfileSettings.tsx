"use client";

/*
 * Settings ▸ Account details (docs/org-settings-spec.md §2.3): photo, preferred name and job title (saved on blur or
 * Enter, with a quiet "Saved") and the sign-in email (read-only). Devices live in Sessions and devices.
 */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Popover } from "radix-ui";
import { useRef, useState, useTransition } from "react";
import { setAvatar, updateProfile } from "@/server/settings-actions";
import { Button } from "@/components/ui/Button";
import { ImageUpload } from "@/components/ui/ImageUpload";
import { Field, Input } from "@/components/ui/Input";
import { Avatar } from "@/components/ui/Avatar";

type Props = {
  name: string;
  jobTitle: string;
  email: string;
  avatarUrl?: string;
};

export function ProfileSettings({ name, jobTitle, email, avatarUrl }: Props) {
  const t = useTranslations("settings.profile");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Partial<Record<"name" | "jobTitle" | "photo", string>>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const values = useRef({ name, jobTitle });
  const [open, setOpen] = useState(false);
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
    <Field label={label} error={errors[key]} hint={saved === key ? t("saved") : undefined}>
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
    <section aria-label={t("accountDetails")} className="flex flex-col gap-8">
      <div className="flex items-center gap-4">
        <Avatar name={name} url={avatarUrl} size="xl" />
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            <Popover.Root open={open} onOpenChange={setOpen}>
              <Popover.Trigger asChild>
                <Button size="sm" variant="secondary" disabled={pending}>
                  {avatarUrl ? t("changePhoto") : t("uploadPhoto")}
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="start" sideOffset={6} collisionPadding={12} className="pop-in z-50 w-80 max-w-[calc(100vw-24px)] rounded-md bg-overlay p-3 shadow-md">
                  <ImageUpload shape="circle" maxBytes={2 * 1024 * 1024} current={avatarUrl} onDone={(url) => (photo(url), setOpen(false))} />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            {avatarUrl ? (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => photo(null)}>
                {t("remove")}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-ink-3" aria-live="polite">
            {errors.photo ? <span className="text-danger-ink">{errors.photo}</span> : saved === "photo" ? t("saved") : t("cropAndZoom")}
          </p>
        </div>
      </div>

      <div className="flex max-w-md flex-col gap-4">
        {text("name", t("preferredName"), "name", name, true)}
        {text("jobTitle", t("jobTitle"), "organization-title", jobTitle)}
        <Field label={t("email")} hint={t("changingYourEmailComes")}>
          {(p) => <Input {...p} value={email} readOnly className="text-ink-3" />}
        </Field>
      </div>
    </section>
  );
}

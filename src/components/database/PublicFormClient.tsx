"use client";

/*
 * 7.2.11 Public form renderer (`/f/[token]`), usable by external visitors without signing in.
 */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk, IconCheck } from "@/components/ui/icons";
import { FORM_UPLOAD_EXT, type FormFieldConfig } from "@/lib/forms";
import { formatDuration, parseDuration } from "@/lib/number-format";
import type { Prop } from "@/lib/props/types";

type PublicField = { config: FormFieldConfig; prop: Prop };

export function PublicFormClient({
  token,
  title,
  description,
  thankYou,
  submitLabel,
  redirectUrl,
  people,
  tableTitle,
  fields,
  maxUploadMb,
}: {
  maxUploadMb: number;
  token: string;
  title: string;
  description: string | null;
  thankYou: string;
  submitLabel: string;
  redirectUrl: string | null;
  people: { id: string; name: string }[];
  tableTitle: string;
  fields: PublicField[];
}) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [fileMap, setFileMap] = useState<Record<string, File[]>>({});
  const [hp, setHp] = useState("");
  // Answers sent sooner than 3 s after the page loaded are treated as spam by the server.
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const t = useTranslations("database.publicForm");

  const setVal = (id: string, v: unknown) => setValues((prev) => ({ ...prev, [id]: v }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("_hp", hp);
      fd.set("_t", String(loadedAt));
      const serialized: Record<string, unknown> = {};
      for (const { prop } of fields) {
        const raw = values[prop.id];
        if (prop.type === "duration" && typeof raw === "string" && raw.trim()) {
          const mins = parseDuration(raw);
          if (mins === null) {
            setError(t("needsTime", { name: prop.name }));
            return;
          }
          serialized[prop.id] = mins;
        } else if (prop.type === "number" && typeof raw === "string" && raw.trim()) {
          serialized[prop.id] = Number(raw);
        } else if (raw !== undefined) {
          serialized[prop.id] = raw;
        }
      }
      fd.set("payload", JSON.stringify(serialized));
      for (const [propId, list] of Object.entries(fileMap)) {
        for (const file of list) fd.append(`file:${propId}`, file);
      }

      const res = await fetch(`/api/forms/${token}/submit`, { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; thankYou?: string; redirectUrl?: string | null };
      if (!res.ok || !data.ok) {
        setError(data.error ?? t("failed"));
        return;
      }
      if (data.redirectUrl && /^https:\/\//i.test(data.redirectUrl)) {
        window.location.assign(data.redirectUrl);
        return;
      }
      setDone(data.thankYou || thankYou);
      setValues({});
      setFileMap({});
    });
  };

  if (done) {
    return (
      <div role="status" className="flex flex-col items-start gap-4 pt-2">
        <h1 className="sr-only">{t("submitted")}</h1>
        <p className="flex items-start gap-2.5 text-md text-ink">
          <IconCheck size={20} className="mt-0.5 shrink-0 text-success-ink" aria-hidden />
          <span className="min-w-0">{done}</span>
        </p>
        <Button variant="ghost" onClick={() => (setDone(null), setLoadedAt(Date.now()))} className="-ml-3">
          {t("another")}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" aria-label={tableTitle ? `${title} (${tableTitle})` : title}>
      <header className="flex flex-col gap-2">
        <h1 className="text-page-title font-bold text-ink">{title}</h1>
        {description ? <p className="text-md text-ink-2">{description}</p> : null}
      </header>

      {/* Honeypot: invisible to humans, traps bots */}
      <input
        type="text"
        name="_hp"
        value={hp}
        onChange={(e) => setHp(e.target.value)}
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="pointer-events-none fixed -left-[9999px] h-0 w-0 opacity-0"
      />

      {fields.map(({ config: f, prop }) => {
        const label = f.label || prop.name;
        const val = values[prop.id];
        return (
          <div key={prop.id} className="flex flex-col gap-1.5">
            <label htmlFor={`fld-${prop.id}`} className="text-sm font-medium text-ink">
              {label}
              {f.required ? <span aria-hidden className="ml-0.5 text-danger-ink">*</span> : null}
            </label>
            {f.help ? <p className="-mt-0.5 text-sm text-ink-3">{f.help}</p> : null}

            {prop.type === "checkbox" ? (
              <label className="flex items-center gap-2 text-base text-ink-2">
                <input
                  id={`fld-${prop.id}`}
                  type="checkbox"
                  checked={val === true}
                  onChange={(e) => setVal(prop.id, e.target.checked)}
                  className="size-4 accent-(--accent)"
                />
                <span>{t("yes")}</span>
              </label>
            ) : prop.type === "select" || prop.type === "status" ? (
              <select
                id={`fld-${prop.id}`}
                required={f.required}
                value={typeof val === "string" ? val : ""}
                onChange={(e) => setVal(prop.id, e.target.value || null)}
                className={cx(fieldClass, "border-line-input h-11 px-3 text-base sm:h-9 sm:px-2.5")}
              >
                <option value="">{t("choose")}</option>
                {prop.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : prop.type === "person" ? (
              <select
                id={`fld-${prop.id}`}
                required={f.required}
                value={Array.isArray(val) ? ((val as string[])[0] ?? "") : ""}
                onChange={(e) => setVal(prop.id, e.target.value ? [e.target.value] : null)}
                className={cx(fieldClass, "border-line-input h-11 px-3 text-base sm:h-9 sm:px-2.5")}
              >
                <option value="">{t("choose")}</option>
                {people.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            ) : prop.type === "multi_select" ? (
              <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
                {prop.options.map((o) => {
                  const arr = Array.isArray(val) ? (val as string[]) : [];
                  const on = arr.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setVal(prop.id, on ? arr.filter((x) => x !== o.id) : [...arr, o.id])}
                      className={cx(
                        "h-8 rounded-sm border px-2.5 text-sm font-medium transition-colors max-sm:h-11",
                        on ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-surface-raised text-ink-2 shadow-xs hover:bg-hover hover:text-ink",
                      )}
                    >
                      {o.name}
                    </button>
                  );
                })}
              </div>
            ) : prop.type === "files" ? (
              <>
                <input
                  id={`fld-${prop.id}`}
                  type="file"
                  accept={FORM_UPLOAD_EXT.map((x) => `.${x}`).join(",")}
                  required={f.required}
                  multiple={Math.min(prop.config?.files?.max ?? 5, 5) > 1}
                  aria-describedby={`fld-${prop.id}-limits`}
                  onChange={(e) => setFileMap((prev) => ({ ...prev, [prop.id]: [...(e.target.files ?? [])] }))}
                  className="min-w-0 text-sm text-ink-2 file:mr-3 file:h-8 file:rounded-sm file:border file:border-line-strong file:bg-surface-raised file:px-3 file:text-sm file:font-medium file:text-ink file:shadow-xs hover:file:bg-hover max-sm:file:h-11"
                />
                <p id={`fld-${prop.id}-limits`} className="text-sm text-ink-3">
                  {t("limits", { types: FORM_UPLOAD_EXT.map((x) => x.toUpperCase()).join(", "), max: Math.min(prop.config?.files?.max ?? 5, 5), mb: maxUploadMb })}
                </p>
              </>
            ) : (
              <input
                id={`fld-${prop.id}`}
                type={prop.type === "email" ? "email" : prop.type === "url" ? "url" : prop.type === "phone" ? "tel" : prop.type === "date" ? "date" : prop.type === "number" || prop.type === "rating" || prop.type === "progress" || prop.type === "currency" ? "number" : prop.type === "time" ? "time" : "text"}
                required={f.required}
                placeholder={prop.type === "duration" ? t("durationHint", { example: formatDuration(90) }) : undefined}
                value={typeof val === "string" || typeof val === "number" ? String(val) : ""}
                onChange={(e) => setVal(prop.id, e.target.value)}
                className={cx(fieldClass, "border-line-input h-11 px-3 text-base sm:h-9 sm:px-2.5")}
              />
            )}
          </div>
        );
      })}

      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-danger-ink">
          <IconAtRisk size={15} className="mt-0.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}

      <div className="pt-2">
        <Button type="submit" variant="primary" size="lg" disabled={pending} className="max-sm:h-11 max-sm:w-full">
          {pending ? t("submitting") : submitLabel || t("submit")}
        </Button>
      </div>
    </form>
  );
}

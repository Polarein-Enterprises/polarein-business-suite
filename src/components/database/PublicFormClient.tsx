"use client";

/*
 * 7.2.11 Public form renderer (`/f/[token]`), usable by external visitors without signing in.
 */
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import type { FormFieldConfig } from "@/lib/forms";
import { formatDuration, parseDuration } from "@/lib/number-format";
import type { Prop } from "@/lib/props/types";

type PublicField = { config: FormFieldConfig; prop: Prop };

export function PublicFormClient({
  token,
  title,
  description,
  thankYou,
  tableTitle,
  fields,
}: {
  token: string;
  title: string;
  description: string | null;
  thankYou: string;
  tableTitle: string;
  fields: PublicField[];
}) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [fileMap, setFileMap] = useState<Record<string, File[]>>({});
  const [hp, setHp] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const setVal = (id: string, v: unknown) => setValues((prev) => ({ ...prev, [id]: v }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("_hp", hp);
      const serialized: Record<string, unknown> = {};
      for (const { prop } of fields) {
        const raw = values[prop.id];
        if (prop.type === "duration" && typeof raw === "string" && raw.trim()) {
          const mins = parseDuration(raw);
          if (mins === null) {
            setError(`${prop.name}: Enter hours and minutes as hh:mm.`);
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
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; thankYou?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? "Couldn't submit your response.");
        return;
      }
      setDone(data.thankYou || thankYou);
      setValues({});
      setFileMap({});
    });
  };

  if (done) {
    return (
      <div className="rounded-md border border-(--line) bg-surface/40 p-6">
        <h2 className="text-xl font-semibold text-ink">Response submitted</h2>
        <p className="mt-2 text-base text-ink-2">{done}</p>
        <div className="mt-4">
          <Button variant="ghost" onClick={() => setDone(null)}>
            Submit another response
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <header className="border-b border-(--line) pb-4">
        <p className="text-xs text-ink-3">{tableTitle || "Form"}</p>
        <h1 className="mt-1 text-page-title font-semibold text-ink">{title}</h1>
        {description ? <p className="mt-2 text-base text-ink-2">{description}</p> : null}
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
              {f.required ? <span className="ml-1 text-off-track-ink">*</span> : null}
            </label>
            {f.help ? <p className="text-xs text-ink-3">{f.help}</p> : null}

            {prop.type === "checkbox" ? (
              <label className="flex items-center gap-2 text-base text-ink-2">
                <input
                  id={`fld-${prop.id}`}
                  type="checkbox"
                  checked={val === true}
                  onChange={(e) => setVal(prop.id, e.target.checked)}
                  className="size-4 accent-(--accent-mark)"
                />
                <span>Yes</span>
              </label>
            ) : prop.type === "select" || prop.type === "status" ? (
              <select
                id={`fld-${prop.id}`}
                required={f.required}
                value={typeof val === "string" ? val : ""}
                onChange={(e) => setVal(prop.id, e.target.value || null)}
                className={cx(fieldClass, "border-line-input h-9 px-2.5 text-base")}
              >
                <option value="">Choose…</option>
                {prop.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : prop.type === "multi_select" ? (
              <div className="flex flex-wrap gap-2 rounded-sm border border-line-input p-2">
                {prop.options.map((o) => {
                  const arr = Array.isArray(val) ? (val as string[]) : [];
                  const on = arr.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setVal(prop.id, on ? arr.filter((x) => x !== o.id) : [...arr, o.id])}
                      className={cx("rounded-xs border px-2 py-0.5 text-sm", on ? "border-ink text-ink" : "border-line text-ink-3 hover:text-ink")}
                    >
                      {o.name}
                    </button>
                  );
                })}
              </div>
            ) : prop.type === "files" ? (
              <input
                id={`fld-${prop.id}`}
                type="file"
                required={f.required}
                multiple={(prop.config?.files?.max ?? 10) > 1}
                onChange={(e) => setFileMap((prev) => ({ ...prev, [prop.id]: [...(e.target.files ?? [])] }))}
                className="text-sm text-ink-2 file:mr-3 file:rounded-xs file:border file:border-line file:bg-elevated file:px-3 file:py-1.5 file:text-sm file:text-ink"
              />
            ) : (
              <input
                id={`fld-${prop.id}`}
                type={prop.type === "email" ? "email" : prop.type === "url" ? "url" : prop.type === "phone" ? "tel" : prop.type === "date" ? "date" : prop.type === "number" ? "number" : "text"}
                required={f.required}
                placeholder={prop.type === "duration" ? `hh:mm (e.g. ${formatDuration(90)})` : undefined}
                value={typeof val === "string" || typeof val === "number" ? String(val) : ""}
                onChange={(e) => setVal(prop.id, e.target.value)}
                className={cx(fieldClass, "border-line-input h-9 px-2.5 text-base")}
              />
            )}
          </div>
        );
      })}

      {error ? (
        <p role="alert" className="text-sm text-off-track-ink">
          {error}
        </p>
      ) : null}

      <div className="pt-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Submitting…" : "Submit"}
        </Button>
      </div>
    </form>
  );
}

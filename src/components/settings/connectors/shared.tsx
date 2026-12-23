"use client";

/* 7.9 the pieces the connector screens share: a dialog that asks before losing typing, a value shown once, a confirm. */
import { useTranslations } from "next-intl";
import { useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, selectClass } from "@/components/ui/Input";
import { IconCheck, IconCopy } from "@/components/ui/icons";
import { errorText } from "@/lib/refusal";

export const touch = "max-sm:h-11";
export const check = "flex min-h-8 items-center gap-2 text-sm text-ink max-sm:min-h-11";

/** Runs a server call: one at a time, its error in words. */
export function useRun() {
  const t = useTranslations("connectors.ui");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const run = (fn: () => Promise<void>) =>
    start(async () => {
      setError(undefined);
      try {
        await fn();
      } catch (e) {
        setError(errorText(e, t("failed")));
      }
    });
  return { pending, error, run };
}

export const Problem = ({ text }: { text?: string | null }) => (text ? <p role="alert" className="text-sm break-words text-danger-ink">{text}</p> : null);

/** A form in a dialog. Enter saves; closing with changes asks first. */
export function FormDialog({ title, dirty, saveLabel, onSave, onClose, children }: { title: string; dirty: boolean; saveLabel: string; onSave: () => Promise<void>; onClose: () => void; children: ReactNode }) {
  const t = useTranslations("connectors.ui");
  const { pending, error, run } = useRun();
  const close = () => {
    if (!dirty || confirm(t("discard"))) onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={title} pinned>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(onSave);
        }}
      >
        {children}
        {/* The title above and Save here stay in view while a long form scrolls. */}
        <div className="sticky bottom-0 z-10 flex flex-wrap justify-end gap-2 bg-overlay pt-1">
          <div className="w-full empty:hidden"><Problem text={error} /></div>
          <Button type="button" className={touch} onClick={close}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" className={touch} disabled={pending}>{saveLabel}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Pick({ label, value, onChange, options, empty, required = true }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; name: string }[]; empty?: string; required?: boolean }) {
  const t = useTranslations("connectors.ui");
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium text-ink-2">
      {label}
      <select className={selectClass} value={value} required={required} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty ?? t("choose")}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>{o.name}</option>
        ))}
      </select>
    </label>
  );
}

export function Text({ label, value, onChange, secret, ...rest }: { label: string; value: string; onChange: (v: string) => void; secret?: boolean; type?: string; min?: number; max?: number; placeholder?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium text-ink-2">
      {label}
      <Input required value={value} onChange={(e) => onChange(e.target.value)} {...(secret ? { type: "password", autoComplete: "new-password" } : { autoComplete: "off" })} {...rest} />
    </label>
  );
}

export type Once = { label: "secret" | "address" | "token" | "verifyToken" | "serverAddress"; value: string }[];

/** Over plain http there is no navigator.clipboard: the shown text is selected and copied the old way. */
async function copy(id: string, value: string): Promise<boolean> {
  if (navigator.clipboard) return navigator.clipboard.writeText(value).then(() => true, () => false);
  const node = document.getElementById(id);
  if (!node) return false;
  getSelection()?.selectAllChildren(node);
  return document.execCommand("copy");
}

/** Values that exist only now: each with Copy. */
export function ShownOnce({ values, onClose }: { values: Once; onClose: () => void }) {
  const t = useTranslations("connectors.ui");
  const [copied, setCopied] = useState<number[]>([]);
  // Esc or a click outside before every value was copied asks first: they can't be shown again.
  const close = () => (values.every((_, i) => copied.includes(i)) || confirm(t("closeUncopied"))) && onClose();
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={t("shownOnce")} footer={<Button variant="primary" className={touch} onClick={onClose}>{t("done")}</Button>}>
      {values.map((v, i) => (
        <div key={v.label} className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-2">{t(v.label)}</span>
          <div className="flex items-start gap-2">
            <code id={`once-${i}`} className="min-w-0 flex-1 rounded-sm bg-hover px-2 py-1.5 text-sm break-all select-all">{v.value}</code>
            <Button className={touch} icon={copied.includes(i) ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={() => void copy(`once-${i}`, v.value).then((ok) => ok && setCopied((c) => [...c, i]))}>
              {copied.includes(i) ? t("copied") : t("copy")}
            </Button>
          </div>
        </div>
      ))}
    </Dialog>
  );
}

export type Confirm = { title: string; body: string; action: string; run: () => Promise<void> };

export function ConfirmDialog({ title, body, action, run: act, onClose }: Confirm & { onClose: () => void }) {
  const t = useTranslations("connectors.ui");
  const { pending, error, run } = useRun();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      footer={
        <>
          <Button className={touch} onClick={onClose}>{t("cancel")}</Button>
          <Button variant="danger" className={touch} disabled={pending} onClick={() => run(act)}>{action}</Button>
        </>
      }
    >
      <p className="text-sm text-ink-2">{body}</p>
      <Problem text={error} />
    </Dialog>
  );
}

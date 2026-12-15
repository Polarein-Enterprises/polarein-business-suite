"use client";
/*
 * Transfer ownership / Make owner (docs/org-settings-spec.md §2.6). Opened from General ▸ Danger zone, and from
 * People ▸ ⋯ ▸ Make owner with `initialTargetId`. Only active members and admins can be picked (pass everyone; guests,
 * owners and deactivated people are left out here). "Keep me as an owner" is off by default: then I become an admin.
 */
import { useState, useTransition } from "react";
import { transferOwnership } from "@/server/org-lifecycle-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";

export type TransferPerson = { id: string; name: string; email: string; role: string; active?: boolean };

export function TransferOwnershipDialog({
  open,
  onOpenChange,
  people,
  initialTargetId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: TransferPerson[];
  initialTargetId?: string;
}) {
  const choices = people.filter((p) => (p.role === "member" || p.role === "admin") && p.active !== false);
  const first = () => (choices.some((p) => p.id === initialTargetId) ? initialTargetId! : (choices[0]?.id ?? ""));
  const [target, setTarget] = useState(first);
  const [keep, setKeep] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Each opening starts fresh: the given person (or the first), the box off.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) (setTarget(first()), setKeep(false), setError(null));
  }

  const name = choices.find((p) => p.id === target)?.name ?? "They";
  const submit = () =>
    start(async () => {
      const r = await transferOwnership(target, keep);
      if (!r.ok) return setError(r.error);
      onOpenChange(false);
    });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={keep ? "Make owner" : "Transfer ownership"}
      description="Owners can manage everything, including Security, other owners and deleting the organisation."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" disabled={!target || pending} onClick={submit}>
            {pending ? "Saving…" : keep ? "Make owner" : "Transfer"}
          </Button>
        </>
      }
    >
      {choices.length ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (target && !pending) submit();
          }}
        >
          <Field label="New owner">
            {(p) => (
              <select {...p} value={target} onChange={(e) => setTarget(e.target.value)} className={cx(fieldClass, "h-11 border-line-input px-2 text-base min-[768px]:h-8")}>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.email}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="size-4 shrink-0 accent-(--accent)" />
            Keep me as an owner
          </label>
          <p className="text-sm text-ink-2">{keep ? `${name} becomes an owner. You stay an owner too.` : `${name} becomes an owner. You become an admin.`}</p>
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <p className="text-sm text-ink-2">There's no active member or admin to hand ownership to. Invite someone, or make a guest a member first.</p>
      )}
    </Dialog>
  );
}

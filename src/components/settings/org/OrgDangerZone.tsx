"use client";
/*
 * General ▸ Danger zone (docs/org-settings-spec.md §2.4, §2.6): Leave organisation for everyone (not the last owner),
 * Transfer ownership and Delete organisation for owners. Above it, Export all content for owners and admins. Server: src/server/org-lifecycle-actions.ts. Leaving and
 * deleting redirect from the server (the next organisation's Home, or /login).
 */
import { useState, useTransition, type ReactNode } from "react";
import { deleteNameMatches, LAST_OWNER_HINT } from "@/lib/org-lifecycle";
import { deleteOrganisation, leaveOrganisation } from "@/server/org-lifecycle-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { TransferOwnershipDialog, type TransferPerson } from "./TransferOwnershipDialog";

export type DangerZoneProps = {
  orgName: string;
  isOwner: boolean;
  /** I'm the only active owner: Leave is disabled. */
  lastOwner: boolean;
  /** Owners only: who ownership can go to, and what Delete lists. */
  people: TransferPerson[];
  counts: { teamspaces: number; pages: number; members: number } | null;
  /** Deleting signs me out: I have no other organisation. */
  onlyOrg: boolean;
  /** Owners and admins: the Export all content row above the danger zone. */
  canExport: boolean;
};

const EXPORT_URL = "/api/organisation/export";

const n = (k: number, one: string) => `${k.toLocaleString("en-IN")} ${k === 1 ? one : `${one}s`}`;

function Row({ title, hint, children }: { title: string; hint: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 min-[640px]:flex-row min-[640px]:items-center min-[640px]:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="text-sm text-ink-3">{hint}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const Alert = ({ error }: { error: string | null }) =>
  error ? (
    <p role="alert" className="text-sm text-danger-ink">
      {error}
    </p>
  ) : null;

function LeaveDialog({ open, onOpenChange, orgName }: { open: boolean; onOpenChange: (o: boolean) => void; orgName: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (setError(null), onOpenChange(o))}
      title={`Leave ${orgName}?`}
      description="You lose access to its teamspaces and pages. Your private pages stay in the organisation. An admin can invite you back."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await leaveOrganisation();
                if (!r.ok) setError(r.error);
              })
            }
          >
            {pending ? "Leaving…" : "Leave"}
          </Button>
        </>
      }
    >
      <Alert error={error} />
    </Dialog>
  );
}

function DeleteDialog({ open, onOpenChange, orgName, counts, onlyOrg }: { open: boolean; onOpenChange: (o: boolean) => void; orgName: string; counts: DangerZoneProps["counts"]; onlyOrg: boolean }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ok = deleteNameMatches(typed, orgName);
  const reset = (o: boolean) => {
    if (!o) (setStep(1), setTyped(""), setError(null));
    onOpenChange(o);
  };
  const submit = () =>
    start(async () => {
      const r = await deleteOrganisation(typed);
      if (!r.ok) setError(r.error);
    });
  return (
    <Dialog
      open={open}
      onOpenChange={reset}
      title={`Delete ${orgName}?`}
      description="Everyone loses access. Export first if you need a copy."
      footer={
        step === 1 ? (
          <>
            <Button onClick={() => reset(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => setStep(2)}>
              Continue
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => reset(false)}>Cancel</Button>
            <Button variant="danger" disabled={!ok || pending} onClick={submit}>
              {pending ? "Deleting…" : "Delete organisation"}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4 text-sm text-ink-2">
        {counts ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>{n(counts.teamspaces, "teamspace")}</li>
            <li>{n(counts.pages, "page")}</li>
            <li>{n(counts.members, "member")}</li>
          </ul>
        ) : null}
        <p>
          Any owner can cancel within 7 days. After that it's gone.{" "}
          <a href={EXPORT_URL} download className="font-medium text-accent-text underline-offset-2 hover:underline">
            Export all content
          </a>
        </p>
        {onlyOrg ? <p className="font-medium text-ink">This is your only organisation, so you'll be signed out.</p> : null}
        {step === 2 ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (ok && !pending) submit();
            }}
          >
            <Field
              label={
                <>
                  Type <strong className="font-semibold text-ink">{orgName}</strong> to confirm
                </>
              }
            >
              {(p) => <Input {...p} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />}
            </Field>
          </form>
        ) : null}
        <Alert error={error} />
      </div>
    </Dialog>
  );
}

export function OrgDangerZone(p: DangerZoneProps) {
  const [open, setOpen] = useState<"leave" | "transfer" | "delete" | null>(null);
  const toggle = (which: NonNullable<typeof open>) => (o: boolean) => setOpen(o ? which : null);
  return (
    <>
    {p.canExport ? (
      <section aria-labelledby="export-all" className="flex flex-col gap-3">
        <h2 id="export-all" className="text-md font-semibold text-ink">
          Export
        </h2>
        <div className="rounded-md border border-line">
          <Row title="Export all content" hint="Download the organisation's pages and tables as a .zip.">
            <Button asChild>
              <a href={EXPORT_URL} download>
                Export
              </a>
            </Button>
          </Row>
        </div>
      </section>
    ) : null}
    <section aria-labelledby="danger-zone" className="flex flex-col gap-3 pt-2">
      <h2 id="danger-zone" className="text-md font-semibold text-danger-ink">
        Danger zone
      </h2>
      <div className="flex flex-col divide-y divide-line rounded-md border border-danger/50">
        <Row title="Leave organisation" hint={p.lastOwner ? LAST_OWNER_HINT : "You lose access to its teamspaces and pages. An admin can invite you back."}>
          <Button className="text-danger-ink" disabled={p.lastOwner} onClick={() => setOpen("leave")}>
            Leave
          </Button>
        </Row>
        {p.isOwner ? (
          <>
            <Row title="Transfer ownership" hint="Make a member or admin an owner. You become an admin, unless you keep it.">
              <Button onClick={() => setOpen("transfer")}>Transfer</Button>
            </Row>
            <Row title="Delete organisation" hint="Everyone loses access. Any owner can cancel within 7 days.">
              <Button className="text-danger-ink" onClick={() => setOpen("delete")}>
                Delete
              </Button>
            </Row>
          </>
        ) : null}
      </div>
      <LeaveDialog open={open === "leave"} onOpenChange={toggle("leave")} orgName={p.orgName} />
      {p.isOwner ? (
        <>
          <TransferOwnershipDialog open={open === "transfer"} onOpenChange={toggle("transfer")} people={p.people} />
          <DeleteDialog open={open === "delete"} onOpenChange={toggle("delete")} orgName={p.orgName} counts={p.counts} onlyOrg={p.onlyOrg} />
        </>
      ) : null}
    </section>
    </>
  );
}

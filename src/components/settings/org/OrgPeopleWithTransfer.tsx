"use client";

/* People with "⋯ ▸ Make owner…" (owners only), which opens the Transfer ownership dialog on that person. */
import { useState, type ComponentProps } from "react";
import { OrgPeople } from "./OrgPeople";
import { TransferOwnershipDialog } from "./TransferOwnershipDialog";

export function OrgPeopleWithTransfer(props: Omit<ComponentProps<typeof OrgPeople>, "onMakeOwner">) {
  const [target, setTarget] = useState<string | null>(null);
  const owner = props.meRole === "owner";
  return (
    <>
      <OrgPeople {...props} onMakeOwner={owner ? (p) => setTarget(p.id) : undefined} />
      {owner ? (
        <TransferOwnershipDialog
          open={target !== null}
          onOpenChange={(o) => !o && setTarget(null)}
          people={props.data.people}
          initialTargetId={target ?? undefined}
        />
      ) : null}
    </>
  );
}

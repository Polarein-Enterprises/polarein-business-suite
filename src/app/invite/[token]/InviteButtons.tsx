"use client";

/* The landing page's buttons. Nothing happens until one is pressed: mail scanners open links. */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { switchWorkspace } from "@/server/auth-actions";
import { acceptInvitation } from "@/server/general/invitation-actions";
import { switchAccount } from "./actions";

/** Accept (with `token`) or open the organisation already joined (with `workspaceId`). */
export function Enter({ label, failed, token, workspaceId }: { label: string; failed: string; token?: string; workspaceId?: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const enter = () =>
    start(async () => {
      setError(undefined);
      try {
        let id = workspaceId;
        if (token) {
          const r = await acceptInvitation(token);
          if (!r.ok) return setError(r.error);
          id = r.workspaceId;
        }
        const s = await switchWorkspace(id!);
        if (!s.ok) return setError(s.error);
        router.push("/");
      } catch {
        setError(failed);
      }
    });
  return (
    <>
      <Button variant="primary" size="lg" className="max-[767px]:h-11" loading={pending} disabled={pending} onClick={enter}>
        {label}
      </Button>
      {error ? (
        <p role="alert" className="text-center text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function SwitchAccount({ label, token }: { label: string; token: string }) {
  const [pending, start] = useTransition();
  return (
    <Button size="lg" className="max-[767px]:h-11" loading={pending} disabled={pending} onClick={() => start(() => switchAccount(token))}>
      {label}
    </Button>
  );
}

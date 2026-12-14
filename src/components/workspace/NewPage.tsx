"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { createPage } from "@/server/actions";
import { Button } from "@/components/ui/Button";
import { IconPlus } from "@/components/ui/icons";

/** "New page" in My pages: creates a private top-level page and opens it. */
export function NewPage() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      className="-mr-2.5"
      icon={<IconPlus size={14} />}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await createPage({ teamspaceId: null });
          if (r.ok) router.push(`/p/${r.data}`);
        })
      }
    >
      New page
    </Button>
  );
}

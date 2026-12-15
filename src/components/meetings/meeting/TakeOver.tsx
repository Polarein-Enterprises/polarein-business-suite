"use client";
/* 7.3 an organisation admin opening a meeting they can't see: only "Take over this meeting" (written to the admin log). */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { takeOverMeeting } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";

export function TakeOver({ meetingId }: { meetingId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto flex max-w-[480px] flex-col gap-3 pt-16">
      <h1 className="text-title font-bold text-ink">You don't have access to this meeting</h1>
      <p className="text-base text-ink-2">As an admin you can take it over. You become its owner, the previous owner stays an attendee, and this is written to the admin log.</p>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <Button
        variant="primary"
        className="w-fit"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await takeOverMeeting(meetingId);
          setBusy(false);
          if (r.ok) router.refresh();
          else setError(r.error);
        }}
      >
        Take over this meeting
      </Button>
    </div>
  );
}

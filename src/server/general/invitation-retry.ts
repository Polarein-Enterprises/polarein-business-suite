/*
 * 7.8 GP-7: an invitation mail that surely did not go out (safeToRetry) is tried 5 more times. The link's token exists only in
 * memory (the database keeps its hash), so the retries live in the process that sent it: a restart drops them, and the row's
 * "failed" state and its Resend button stay. ponytail: durable retries need a column for the sealed token.
 */
export const RETRY_MINUTES = [1, 5, 15, 60, 240];

/** Replaced in tests. */
export const retryTimer = { run: (job: () => Promise<void>, ms: number) => void setTimeout(() => void job().catch((e) => console.error("[invitation-retry]", e instanceof Error ? e.message : e)), ms).unref() };

/** `attempt` sends once and says whether trying again is still safe and worth it. */
export function retryMail(attempt: () => Promise<boolean>, n = 0) {
  if (n < RETRY_MINUTES.length) retryTimer.run(async () => void ((await attempt()) && retryMail(attempt, n + 1)), RETRY_MINUTES[n] * 60_000);
}

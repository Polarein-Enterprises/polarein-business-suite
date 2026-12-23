/* 7.8 GP-3: setup checks, shared by the wizard and About and health. */
export const SETUP_CHECK_IDS = ["google", "public_address", "realtime", "smtp", "push", "storage", "database", "worker", "backup"] as const;
export type SetupCheckId = (typeof SETUP_CHECK_IDS)[number];
export type SetupCheckResult = { id: SetupCheckId; title: string; status: "passed" | "failed" | "skipped"; fix?: string };

/** Finish needs the Google check (nobody could sign in without it); the rest are "To fix later". No result counts as failed. */
export const canFinishSetup = (results: readonly SetupCheckResult[]) => {
  const google = results.filter((r) => r.id === "google");
  return google.length > 0 && google.every((r) => r.status === "passed");
};
export const toFixLater = (results: readonly SetupCheckResult[]) => results.filter((r) => r.status === "failed" && r.id !== "google");

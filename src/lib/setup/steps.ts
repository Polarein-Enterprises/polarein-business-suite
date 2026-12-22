/* 7.8 GP-3: the wizard's steps, who may reach it, and what the first step accepts. Pure. */
import { z } from "zod";
import { isTimeZone } from "../appearance";
import { cleanDomain, UNSAFE_CHARS } from "./domain";

export const SETUP_STEPS = ["firm", "google", "admin", "email", "teamspaces", "people", "finish"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupStatus = "not_started" | "in_progress" | "workspace_created" | "complete";

export const isSetupStep = (v: unknown): v is SetupStep => (SETUP_STEPS as readonly unknown[]).includes(v);
export const nextStep = (s: SetupStep): SetupStep | null => SETUP_STEPS[SETUP_STEPS.indexOf(s) + 1] ?? null;
export const prevStep = (s: SetupStep): SetupStep | null => SETUP_STEPS[SETUP_STEPS.indexOf(s) - 1] ?? null;

/** Steps after "admin" need the workspace to exist. */
const afterClaim = (s: SetupStep) => SETUP_STEPS.indexOf(s) > SETUP_STEPS.indexOf("admin");

/** Steps before the claim write the draft; after it they write real settings. Nothing is saved once complete. */
export function canSaveStep(step: unknown, status: SetupStatus): boolean {
  if (!isSetupStep(step) || status === "complete") return false;
  return afterClaim(step) === (status === "workspace_created");
}

/** The step to reopen, repaired when `current_step` does not fit the status. */
export function resumeStep(status: SetupStatus, current: unknown): SetupStep {
  if (status === "workspace_created") return isSetupStep(current) && afterClaim(current) ? current : "email";
  if (!isSetupStep(current)) return "firm";
  return afterClaim(current) ? "admin" : current;
}

const MOVES: Record<SetupStatus, SetupStatus[]> = {
  not_started: ["in_progress"],
  in_progress: ["workspace_created"],
  workspace_created: ["complete"],
  complete: [],
};
export const canMoveSetupStatus = (from: SetupStatus, to: SetupStatus) => MOVES[from]?.includes(to) ?? false;

/**
 * "gone" answers 404. With no workspace the token cookie opens the wizard; once one exists only the first
 * admin's session does, and only while their own wizard is unfinished. A database that already held a
 * workspace never reaches it.
 */
export function setupAccess(a: {
  status: SetupStatus;
  workspaceExists: boolean;
  hasSetupCookie: boolean;
  isFirstAdmin: boolean;
}): "ok" | "needs_token" | "gone" {
  if (a.status === "complete") return "gone";
  if (!a.workspaceExists) return a.hasSetupCookie ? "ok" : "needs_token";
  return a.status === "workspace_created" && a.isFirstAdmin ? "ok" : "gone";
}

/** Step 1, "Your firm", as saved in `setup_state.draft`. The wizard requires a domain: the claim checks it. */
export const firmDraftSchema = (readyLanguages: readonly string[]) =>
  z.strictObject({
    name: z.string().trim().min(1).max(80).refine((v) => !UNSAFE_CHARS.test(v), "Remove the hidden characters"),
    googleDomain: z.string().transform((v, ctx) => {
      const d = cleanDomain(v);
      if (d) return d;
      ctx.addIssue({ code: "custom", message: "Enter a domain such as example.com" });
      return z.NEVER;
    }),
    timezone: z.string().refine(isTimeZone, "Pick a time zone"),
    language: z.string().refine((v) => readyLanguages.includes(v), "Pick a language"),
  });
export type FirmDraft = z.infer<ReturnType<typeof firmDraftSchema>>;

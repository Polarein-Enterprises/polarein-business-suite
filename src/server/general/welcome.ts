/*
 * 7.8 GP-8: where a person stands in the welcome flow (onboarding_state). No row means finished, so everyone who existed before
 * 7.8 is never sent there; only new invitations make a row. Guests (clients) never see it. The layouts call welcomeDue().
 */
import "server-only";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { readGeneralSettings } from "@/lib/general-settings";
import { db, schema } from "../db";
import { getWorkspace, type CurrentUser } from "../session";

export const WELCOME_STEPS = ["profile", "region", "teamspaces", "tour"] as const;
export type WelcomeStep = (typeof WELCOME_STEPS)[number];
/** The statuses in which the flow is still open. */
export const WELCOME_OPEN = ["pending", "in_progress"] as ("pending" | "in_progress")[];

type Who = Pick<CurrentUser, "id" | "workspaceId" | "role" | "settings">;

/** The person's own row, whether the app should send them to /welcome, and which tips they may see. */
export const welcomeState = cache(async (user: Who) => {
  const [[row], ws] = await Promise.all([
    db.select().from(schema.onboardingState).where(eq(schema.onboardingState.userId, user.id)),
    getWorkspace(user.workspaceId), // already read by the layouts
  ]);
  const mine = user.role === "guest" ? undefined : row;
  const open = !!mine && WELCOME_OPEN.includes(mine.welcomeStatus as "pending");
  const step = WELCOME_STEPS.find((s) => s === mine?.currentStep) ?? "profile";
  return {
    due: open && readGeneralSettings(ws?.settings)["welcome.enabled"],
    status: mine?.welcomeStatus ?? ("completed" as const),
    step,
    completedSteps: mine?.completedSteps ?? [],
    /** Tips are only for people who came through an invitation after 7.8, until they hide them. */
    tips: { show: !!mine && !readGeneralSettings(user.settings)["general.hideTips"], dismissed: mine?.dismissedTips ?? [] },
    workspaceSettings: ws?.settings,
  };
});

/**
 * True when Home should send this person to /welcome. Not at the tour step: the tour runs over the app (WelcomeLayer),
 * and /welcome sends that step back to Home, so the two never bounce. Guests cost no read.
 */
export async function welcomeDue(user: Who) {
  if (user.role === "guest") return false;
  const state = await welcomeState(user);
  return state.due && state.step !== "tour";
}

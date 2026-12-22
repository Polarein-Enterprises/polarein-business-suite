"use server";
/*
 * 7.8 GP-8: the welcome flow and tips. Everything here reads and writes the signed-in person's own row and settings only
 * (never a "View as" one). Joining a teamspace on step 3 is the existing joinTeamspace (teamspace-join-actions.ts).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { listLanguages } from "@/i18n/translator";
import { DEFAULTS, resolveSettings, settingsSchema } from "@/lib/appearance";
import { avatarOf } from "@/lib/avatar";
import { readGeneralSettings } from "@/lib/general-settings";
import { db, schema } from "../db";
import { AppError } from "../pages";
import { getBaseUser, getCurrentUser } from "../session";
import { updateProfile } from "../settings-actions";
import { browseTeamspaces } from "../teamspace-join-actions";
import { WELCOME_OPEN, WELCOME_STEPS, welcomeState, type WelcomeStep } from "./welcome";

const { onboardingState: onboarding, users } = schema;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const requireMe = async () => (await getBaseUser()) ?? (await getCurrentUser());

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    const data = await fn();
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

/** The languages the workspace offers: the shipped ones that aren't switched off. */
const languagesFor = (workspaceSettings: unknown) => {
  const off = readGeneralSettings(workspaceSettings)["workspace.languagesOff"];
  return listLanguages().filter((l) => !off.includes(l.code));
};

/** What the welcome screen and the tips need. "" in `mine` means the person follows the workspace (`firm`). */
export async function getWelcome() {
  const user = await requireMe();
  const { workspaceSettings, ...state } = await welcomeState(user);
  const own = (user.settings ?? {}) as Record<string, unknown>;
  const text = (k: string) => (typeof own[k] === "string" ? (own[k] as string) : "");
  const firm = resolveSettings(DEFAULTS, workspaceSettings, null);
  return {
    ...state,
    name: user.name,
    avatarUrl: avatarOf(user.settings) ?? null,
    mine: { language: text("general.language"), timeZone: text("general.timezone"), dateFormat: text("tables.dateFormat"), timeFormat: text("tables.timeFormat") },
    firm: { language: readGeneralSettings(workspaceSettings)["workspace.language"], timeZone: firm["workspace.timezone"]!, dateFormat: firm["tables.dateFormat"]!, timeFormat: firm["tables.timeFormat"]! },
    languages: languagesFor(workspaceSettings),
  };
}

/** Step 3: the open teamspaces the person isn't in, exactly as Browse lists them (guests get none). */
export async function getWelcomeTeamspaces() {
  await requireMe();
  return (await browseTeamspaces()).filter((t) => t.visibility === "open");
}

const region = z.object({ language: z.string().max(12), timeZone: z.string().max(64), dateFormat: z.string().max(12), timeFormat: z.string().max(12) }).partial().strict();

/** Writes only the keys sent; "" removes one (follow the workspace). Other keys in users.settings stay. */
async function saveRegion(userId: string, workspaceSettings: unknown, input: z.infer<typeof region>) {
  const sent = Object.entries({ "general.language": input.language, "general.timezone": input.timeZone, "tables.dateFormat": input.dateFormat, "tables.timeFormat": input.timeFormat }).filter((e): e is [string, string] => e[1] !== undefined);
  if (!sent.length) return;
  const set = Object.fromEntries(sent.filter(([, v]) => v !== ""));
  if (set["general.language"] && !languagesFor(workspaceSettings).some((l) => l.code === set["general.language"])) throw new AppError("VALIDATION", "Pick one of the languages offered.");
  const { "general.language": _language, ...formats } = set;
  settingsSchema.parse(formats);
  const drop = sent.map(([k]) => k);
  await db
    .update(users)
    .set({ settings: sql`(coalesce(${users.settings}, '{}'::jsonb) - ${sql.raw(`array[${drop.map((k) => `'${k}'`).join(",")}]::text[]`)}) || ${JSON.stringify(set)}::jsonb` })
    .where(eq(users.id, userId));
}

const stepInput = z.discriminatedUnion("step", [
  z.object({ step: z.literal("profile"), data: z.object({ name: z.string() }).strict() }),
  z.object({ step: z.literal("region"), data: region }),
  z.object({ step: z.enum(["teamspaces", "tour"]), data: z.object({}).strict().optional() }),
]);

/** "Next": saves the step's values and remembers where to reopen. Only while the flow is open. */
export async function saveWelcomeStep(step: WelcomeStep, data: { name?: string; language?: string; timeZone?: string; dateFormat?: string; timeFormat?: string } = {}) {
  return run(async () => {
    const user = await requireMe();
    const v = stepInput.parse({ step, data });
    const state = await welcomeState(user);
    if (!(WELCOME_OPEN as string[]).includes(state.status)) throw new AppError("CONFLICT", "The welcome tour is finished.");
    if (v.step === "profile") {
      const saved = await updateProfile({ name: v.data.name, jobTitle: user.jobTitle ?? "" }); // today's name rules and audit line
      if (!saved.ok) throw new AppError("VALIDATION", saved.error);
    }
    if (v.step === "region") await saveRegion(user.id, state.workspaceSettings, v.data);
    let next: WelcomeStep = WELCOME_STEPS[Math.min(WELCOME_STEPS.indexOf(v.step) + 1, WELCOME_STEPS.length - 1)]!;
    // The screen leaves out an empty teamspaces step, so the saved step must too: the tour then runs over the app.
    if (next === "teamspaces" && !(await getWelcomeTeamspaces()).length) next = "tour";
    await db
      .update(onboarding)
      .set({
        welcomeStatus: "in_progress",
        currentStep: next,
        completedSteps: sql`case when ${v.step} = any(${onboarding.completedSteps}) then ${onboarding.completedSteps} else array_append(${onboarding.completedSteps}, ${v.step}::text) end`,
        updatedAt: new Date(),
      })
      .where(and(eq(onboarding.userId, user.id), inArray(onboarding.welcomeStatus, WELCOME_OPEN)));
    return { next };
  });
}

/** "Finish" or "Skip". Safe to call twice, and does nothing for someone without a row. */
export async function finishWelcome(outcome: "completed" | "skipped") {
  return run(async () => {
    const user = await requireMe();
    const status = z.enum(["completed", "skipped"]).parse(outcome);
    await db
      .update(onboarding)
      .set({ welcomeStatus: status, welcomeFinishedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(onboarding.userId, user.id), inArray(onboarding.welcomeStatus, WELCOME_OPEN)));
    return undefined;
  });
}

/** My account ▸ Show the welcome tour again. Makes the row for someone who never had one; dismissed tips stay dismissed. */
export async function resetWelcome() {
  return run(async () => {
    const user = await requireMe();
    if (user.role === "guest") throw new AppError("FORBIDDEN", "Guests don't have a welcome tour.");
    const start = { welcomeStatus: "pending" as const, currentStep: "profile", completedSteps: [], welcomeFinishedAt: null, updatedAt: new Date() };
    await db.insert(onboarding).values({ userId: user.id, ...start }).onConflictDoUpdate({ target: onboarding.userId, set: start });
    return undefined;
  });
}

/** The x on a tip: it never returns. Nothing to do for someone without a row (they get no tips). */
export async function dismissTip(tipId: string) {
  return run(async () => {
    const user = await requireMe();
    const tip = z.string().regex(/^[a-z0-9_]{1,60}$/, "That isn't a tip.").parse(tipId);
    await db
      .update(onboarding)
      .set({ dismissedTips: sql`array_append(${onboarding.dismissedTips}, ${tip}::text)`, updatedAt: new Date() })
      .where(and(eq(onboarding.userId, user.id), sql`not (${tip} = any(${onboarding.dismissedTips}))`, sql`cardinality(${onboarding.dismissedTips}) < 100`));
    return undefined;
  });
}

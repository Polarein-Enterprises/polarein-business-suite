"use server";
/*
 * 7.8 GP-3: the wizard's actions (/setup). Once setup is over, and on every server that already had a workspace, each one answers
 * as a page that doesn't exist. Before the first owner exists the signed setup cookie is the key; after, that owner's session.
 * Email (step 4), teamspaces and invitations (steps 5 and 6) use the ordinary settings actions.
 */
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { canFinishSetup, SETUP_CHECK_IDS, type SetupCheckId, type SetupCheckResult } from "@/lib/setup/checks-types";
import { isSetupStep, resumeStep, type FirmDraft, type SetupStep } from "@/lib/setup/steps";
import { signSetupCookie } from "@/lib/setup/token";
import { cookieOptions, sessionEmail } from "./auth";
import { runCheck, runChecks } from "./general/checks";
import { finishSetup, saveStep, SETUP_COOKIE, setupViewer, redeemSetupToken } from "./general/setup";
import { setWorkspace } from "./db/tenant";

export type SetupView =
  | { view: "token" }
  | { view: "wizard"; status: "in_progress" | "workspace_created"; step: SetupStep; draft: Partial<FirmDraft>; admin: { name: string; email: string } | null };

const viewer = async () => {
  const v = await setupViewer((await cookies()).get(SETUP_COOKIE)?.value, await sessionEmail());
  if (v.admin) setWorkspace(v.admin.workspaceId);
  return v;
};
const setCookie = async (hash: string) => (await cookies()).set(SETUP_COOKIE, signSetupCookie(process.env.APP_SECRET ?? "", hash, new Date()), cookieOptions(3600));

/** 404 when setup is over or not for this person; back to the token screen when the cookie has run out. */
async function requireSetup() {
  const v = await viewer();
  if (v.access === "gone") notFound();
  if (v.access === "needs_token") redirect("/setup");
  return v;
}

export async function getSetupStatus(): Promise<SetupView> {
  const v = await viewer(); // gate: public (says nothing but "paste the token" until the cookie or the first owner's session)
  if (v.access === "gone") notFound();
  if (v.access === "needs_token") return { view: "token" };
  const status = v.row?.status === "workspace_created" ? "workspace_created" : "in_progress";
  return { view: "wizard", status, step: resumeStep(status, v.row?.currentStep), draft: (v.row?.draft ?? {}) as Partial<FirmDraft>, admin: v.admin && { name: v.admin.name, email: v.admin.email } };
}

export async function verifySetupToken(token: string): Promise<{ ok: true } | { ok: false; error: string }> {
  // gate: public (the printed 256-bit token is the proof; 10 wrong tries lock for 15 minutes)
  if ((await viewer()).access === "gone") notFound();
  const r = await redeemSetupToken(token);
  if (!r.ok) {
    if (r.reason === "gone") notFound();
    return { ok: false, error: r.reason === "locked" ? "Too many wrong tries. Wait 15 minutes." : "That token doesn't match." };
  }
  await setCookie(r.hash);
  return { ok: true };
}

export async function saveSetupStep(step: SetupStep, data?: unknown): Promise<{ ok: true; step: SetupStep } | { ok: false; error: string }> {
  const v = await requireSetup();
  if (!isSetupStep(step)) return { ok: false, error: "That step can't be saved now." };
  const r = await saveStep(step, data);
  if (!v.admin && v.row?.setupTokenHash) await setCookie(v.row.setupTokenHash); // another 60 minutes
  return r;
}

export async function getSetupChecks(): Promise<SetupCheckResult[]> {
  const v = await requireSetup();
  return runChecks({ workspaceId: v.admin?.workspaceId });
}

export async function runSetupCheck(id: SetupCheckId): Promise<SetupCheckResult> {
  const v = await requireSetup();
  if (!SETUP_CHECK_IDS.includes(id)) notFound();
  return runCheck(id, { workspaceId: v.admin?.workspaceId });
}

/** Ends on the home page. A plain answer would re-render /setup first, which is a 404 by then. */
export async function completeSetup(): Promise<{ ok: false; error: string }> {
  const v = await requireSetup();
  if (!v.admin) return { ok: false, error: "Sign in with Google first." };
  if (!canFinishSetup([await runCheck("google")])) return { ok: false, error: "Finish the Google check first." };
  if (!(await finishSetup(v.admin))) notFound();
  (await cookies()).delete(SETUP_COOKIE);
  redirect("/");
}

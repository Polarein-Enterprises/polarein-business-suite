/*
 * 7.8 GP-3: the one-time setup of a new server: who may see the wizard, the printed token, and the first owner's claim.
 * The rules are in src/lib/setup; this file only reads and writes `setup_state`, always under a row lock when it changes it.
 * A database that already holds a workspace never reaches setup, with or without a row. The token is printed by
 * scripts/setup-token.ts. Setup belongs to the installation, so each entry runs without organisation separation (7.8 GP-1).
 */
import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { writeAudit } from "../audit";
import { db, schema } from "../db";
import { asSystem } from "../db/tenant";
import { firstAdminAllowed, UNSAFE_CHARS } from "@/lib/setup/domain";
import { firmDraftSchema, nextStep, setupAccess, canSaveStep, type SetupStep } from "@/lib/setup/steps";
import { checkSetupToken, verifySetupCookie } from "@/lib/setup/token";

const { setupState, workspaces, users } = schema;

export const SETUP_COOKIE = "pbs_setup";
/** Ready languages only (GP-14 adds more). */
export const SETUP_LANGUAGES = ["en"];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const secret = () => process.env.APP_SECRET ?? "";
const workspaceExists = async (q: Tx | typeof db) => (await q.select({ id: workspaces.id }).from(workspaces).limit(1)).length > 0;

/** The one row, locked until the transaction ends; made on first use (already `complete` if a workspace exists). */
async function lockState(tx: Tx) {
  const read = async () => (await tx.select().from(setupState).for("update"))[0];
  const row = await read();
  if (row) return row;
  await tx.insert(setupState).values((await workspaceExists(tx)) ? { status: "complete", completedAt: new Date() } : {}).onConflictDoNothing();
  return read();
}

/** What this browser may do. Reads only. `admin` is set when the signed-in person is the first owner of an unfinished wizard. */
async function setupViewerUnscoped(cookie: string | undefined, email: string | null) {
  const [row] = await db.select().from(setupState).limit(1);
  const exists = await workspaceExists(db);
  let admin: { id: string; name: string; email: string; workspaceId: string } | null = null;
  if (row?.status === "workspace_created" && row.firstAdminId && email) {
    const [u] = await db.select({ id: users.id, name: users.name, email: users.email, workspaceId: users.workspaceId }).from(users)
      .where(and(eq(users.id, row.firstAdminId), eq(users.email, email), eq(users.active, true), isNull(users.removedAt))).limit(1);
    admin = u ?? null;
  }
  const access = setupAccess({
    status: row?.status ?? (exists ? "complete" : "not_started"),
    workspaceExists: exists,
    hasSetupCookie: verifySetupCookie(secret(), cookie, row?.setupTokenHash ?? null, new Date()),
    isFirstAdmin: admin !== null,
  });
  return { access, row: row ?? null, admin };
}
export const setupViewer = (...args: Parameters<typeof setupViewerUnscoped>) => asSystem(() => setupViewerUnscoped(...args));

/** Counts a wrong try (and commits it). "gone" once setup is over or a workspace exists. */
async function redeemSetupTokenUnscoped(input: unknown, now = new Date()): Promise<{ ok: true; hash: string } | { ok: false; reason: "gone" | "wrong" | "locked" }> {
  return db.transaction(async (tx) => {
    const row = await lockState(tx);
    if (row.status === "complete" || (await workspaceExists(tx))) return { ok: false, reason: "gone" } as const;
    const r = checkSetupToken(row, input, now);
    if (!r.ok) {
      if (r.reason === "wrong") await tx.update(setupState).set({ ...r.patch, updatedAt: now }).where(eq(setupState.id, row.id));
      return { ok: false, reason: r.reason === "locked" ? "locked" : "wrong" } as const;
    }
    await tx.update(setupState).set({ ...r.patch, status: "in_progress", updatedAt: now }).where(eq(setupState.id, row.id));
    return { ok: true, hash: row.setupTokenHash! } as const;
  });
}
export const redeemSetupToken = (...args: Parameters<typeof redeemSetupTokenUnscoped>) => asSystem(() => redeemSetupTokenUnscoped(...args));

/** Saves a step and moves on. Only step 1 carries data here; later steps save through their own settings actions. */
async function saveStepUnscoped(step: SetupStep, data: unknown): Promise<{ ok: true; step: SetupStep } | { ok: false; error: string }> {
  let draft: Record<string, unknown> | undefined;
  if (step === "firm") {
    const parsed = firmDraftSchema(SETUP_LANGUAGES).safeParse(data);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the values and try again." };
    draft = parsed.data;
  }
  return db.transaction(async (tx) => {
    const row = await lockState(tx);
    if (!canSaveStep(step, row.status)) return { ok: false, error: "That step can't be saved now." } as const;
    const next = nextStep(step) ?? step;
    await tx.update(setupState).set({ currentStep: next, ...(draft ? { draft } : {}), updatedAt: new Date() }).where(eq(setupState.id, row.id));
    return { ok: true, step: next } as const;
  });
}
export const saveStep = (...args: Parameters<typeof saveStepUnscoped>) => asSystem(() => saveStepUnscoped(...args));

/**
 * The first owner, from a Google sign-in that carries the wizard's cookie (email already verified by the callback). The row lock
 * makes two claims queue, so one wins. The workspace, its owner and the new status commit together or not at all.
 * "not_setup": not a setup sign-in; the callback carries on as usual.
 */
async function claimFirstAdminUnscoped(who: { email: string; name?: unknown }, cookie: string): Promise<"claimed" | "domain" | "taken" | "not_setup"> {
  // Nothing is written or locked without a cookie this server signed, so a junk cookie costs an existing server one read.
  const [seen] = await db.select({ hash: setupState.setupTokenHash, status: setupState.status }).from(setupState).limit(1);
  if (!seen || seen.status === "complete" || !verifySetupCookie(secret(), cookie, seen.hash, new Date())) return "not_setup";
  return db.transaction(async (tx) => {
    const row = await lockState(tx);
    if (row.status === "complete" || !verifySetupCookie(secret(), cookie, row.setupTokenHash, new Date())) return "not_setup";
    if (await workspaceExists(tx)) {
      const [mine] = await tx.select({ id: users.id }).from(users).where(eq(users.email, who.email)).limit(1);
      return row.status === "workspace_created" && !mine ? "taken" : "not_setup";
    }
    if (row.status !== "in_progress") return "not_setup";
    const draft = firmDraftSchema(SETUP_LANGUAGES).safeParse(row.draft);
    if (!draft.success || !firstAdminAllowed(who.email, true, draft.data.googleDomain)) return "domain";
    const name = (typeof who.name === "string" ? who.name.replace(new RegExp(UNSAFE_CHARS, "g"), "").trim().slice(0, 80) : "") || who.email.split("@")[0];
    // The same two rows as Create organisation (auth-actions.ts createWorkspace, which needs an existing member), plus the draft.
    const [ws] = await tx.insert(workspaces).values({
      name: draft.data.name,
      settings: { "workspace.timezone": draft.data.timezone, "workspace.language": draft.data.language, "workspace.googleDomain": draft.data.googleDomain },
    }).returning({ id: workspaces.id });
    const [owner] = await tx.insert(users).values({ workspaceId: ws.id, email: who.email, name, role: "owner" }).returning({ id: users.id });
    await tx.update(setupState).set({ status: "workspace_created", currentStep: "email", workspaceId: ws.id, firstAdminId: owner.id, updatedAt: new Date() }).where(eq(setupState.id, row.id));
    await writeAudit(tx, { workspaceId: ws.id, actorId: owner.id, actorLabel: name, action: "setup.claimed" });
    return "claimed";
  });
}
export const claimFirstAdmin = (...args: Parameters<typeof claimFirstAdminUnscoped>) => asSystem(() => claimFirstAdminUnscoped(...args));

/** Locks the wizard for good: the token and every cookie stop working. The caller has checked that `admin` is the first owner. */
async function finishSetupUnscoped(admin: { id: string; name: string; workspaceId: string }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await lockState(tx);
    if (row.status !== "workspace_created" || row.firstAdminId !== admin.id) return false;
    const now = new Date();
    await tx.update(setupState).set({ status: "complete", currentStep: "finish", draft: {}, setupTokenHash: null, tokenFailures: 0, lockedUntil: null, completedAt: now, updatedAt: now }).where(eq(setupState.id, row.id));
    await writeAudit(tx, { workspaceId: admin.workspaceId, actorId: admin.id, actorLabel: admin.name, action: "setup.completed" });
    return true;
  });
}
export const finishSetup = (...args: Parameters<typeof finishSetupUnscoped>) => asSystem(() => finishSetupUnscoped(...args));

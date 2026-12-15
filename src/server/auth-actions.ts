"use server";
/*
 * 7.0/7.6 sign-in and workspace switching (src/app/login, src/components/shell/WorkspaceMenu.tsx).
 * Only emails that already have an active users row somewhere may sign in: no open sign-up.
 * Email links: one-time, 15 minutes, hashed at rest, deleted on use, sent through a workspace's mail setup.
 */
import { and, eq, gt } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { clientIp } from "@/lib/forms";
import { escapeHtml } from "@/lib/html-export";
import { hashToken, isToken, MAGIC_LINK_MINUTES, newToken, normalizeEmail, WORKSPACE_COOKIE } from "@/lib/auth";
import { cookieOptions, endSession, memberships, startSession } from "./auth";
import { db, schema } from "./db";
import { deliver, emailConfig, emailReady } from "./mailer";
import { hit, sweep } from "./rate-limit";
import { getSignedInEmail, VIEW_AS_COOKIE } from "./session";

const { loginTokens, users, workspaces } = schema;
export type AuthReply = { ok: true; message?: string } | { ok: false; error: string };
const NO_WORKSPACE = "No workspace for this email yet; ask an admin to invite you.";
const SLOW_DOWN = "Too many sign-in attempts. Wait a minute and try again.";

/** Sign-in attempts: 5 a minute per address, 20 a minute per client IP (when TRUST_PROXY makes it knowable). */
async function allowed(email: string) {
  await sweep();
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const ip = clientIp(await headers());
  if (ip && (await hit(`login-ip:${hashToken(ip)}`, windowStart)) > 20) return false;
  return (await hit(`login:${hashToken(email)}`, windowStart)) <= 5;
}

/** Where email links point. Production requires APP_URL: a forged Host header must never pick the link's domain. */
async function linkOrigin() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production") return null;
  return `http://${(await headers()).get("host") ?? "localhost:3100"}`;
}

export async function requestEmailLink(input: string): Promise<AuthReply> {
  const parsed = z.email().max(254).safeParse(normalizeEmail(String(input ?? "")));
  if (!parsed.success) return { ok: false, error: "Enter a valid email address." };
  const email = parsed.data;
  if (!(await allowed(email))) return { ok: false, error: SLOW_DOWN };
  const rows = await memberships(email);
  if (!rows.length) return { ok: false, error: NO_WORKSPACE };
  const origin = await linkOrigin();
  if (!origin) return { ok: false, error: "Email sign-in needs APP_URL set on the server. Ask an admin." };

  const token = newToken();
  await db.delete(loginTokens).where(eq(loginTokens.email, email));
  await db.insert(loginTokens).values({ id: hashToken(token), email, expiresAt: new Date(Date.now() + MAGIC_LINK_MINUTES * 60_000) });
  const url = `${origin}/login?t=${token}`;

  // The first of their workspaces that can send mail sends it.
  for (const row of rows) {
    const cfg = await emailConfig(row.workspaceId);
    if (!emailReady(cfg)) continue;
    const [r] = await deliver(
      cfg,
      [
        {
          to: email,
          subject: "Your PBS sign-in link",
          text: `Sign in to PBS: ${url}\n\nThe link works once, for ${MAGIC_LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.`,
          html: `<p>Sign in to PBS:</p><p><a href="${escapeHtml(url)}">Sign in</a></p><p style="color:#666">The link works once, for ${MAGIC_LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.</p>`,
        },
      ],
      { workspaceId: row.workspaceId, senderId: row.id, itemRef: "login", redact: token },
    );
    if (cfg.mode === "log" && process.env.NODE_ENV !== "production") console.info(`[pbs auth] sign-in link for ${email}: ${url}`);
    if (r?.status !== "failed") return { ok: true, message: `Check ${email} for a sign-in link.` };
  }
  if (process.env.NODE_ENV !== "production") {
    console.info(`[pbs auth] email isn't set up; sign-in link for ${email}: ${url}`);
    return { ok: true, message: "Email isn't set up, so the sign-in link is in the server log (development only)." };
  }
  return { ok: false, error: "Email isn't set up for your workspace. Ask an admin, or continue with Google." };
}

/** Uses an email link (the button on /login?t=…, never a GET, so mail scanners can't spend it). */
export async function signInWithLink(token: string): Promise<AuthReply> {
  if (!isToken(token)) return { ok: false, error: "This sign-in link isn't valid." };
  const [row] = await db.delete(loginTokens).where(and(eq(loginTokens.id, hashToken(token)), gt(loginTokens.expiresAt, new Date()))).returning();
  if (!row) return { ok: false, error: "This sign-in link has expired or was already used. Ask for a new one." };
  if (!(await memberships(row.email)).length) return { ok: false, error: NO_WORKSPACE };
  await startSession(row.email);
  redirect("/");
}

export async function signOut() {
  await endSession();
  const jar = await cookies();
  jar.delete(VIEW_AS_COOKIE);
  redirect("/login");
}

/** Switches to one of my workspaces (refused for any other id). "View as" is per workspace, so it's turned off. */
export async function switchWorkspace(workspaceId: string): Promise<AuthReply> {
  const email = await getSignedInEmail();
  if (!email) redirect("/login");
  if (!(await memberships(email)).some((r) => r.workspaceId === workspaceId)) return { ok: false, error: "You're not a member of that organisation." };
  const jar = await cookies();
  jar.set(WORKSPACE_COOKIE, workspaceId, cookieOptions(365 * 86400));
  jar.delete(VIEW_AS_COOKIE);
  return { ok: true };
}

/** Create organisation: a new workspace with me as its owner (same name as in my current one), then switches to it. */
export async function createWorkspace(input: string): Promise<AuthReply> {
  const name = z.string().trim().min(1).max(80).safeParse(input);
  if (!name.success) return { ok: false, error: "Give the organisation a name (up to 80 characters)." };
  const email = await getSignedInEmail();
  if (!email) redirect("/login");
  const mine = await memberships(email);
  if (!mine.length) return { ok: false, error: NO_WORKSPACE };
  if (mine.length >= 20) return { ok: false, error: "You can be in up to 20 organisations. Leave one first." };
  const id = await db.transaction(async (tx) => {
    const [ws] = await tx.insert(workspaces).values({ name: name.data }).returning({ id: workspaces.id });
    await tx.insert(users).values({ workspaceId: ws.id, email, name: mine[0].name, role: "owner" });
    return ws.id;
  });
  return switchWorkspace(id);
}

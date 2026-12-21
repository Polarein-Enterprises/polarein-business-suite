"use server";
/*
 * 7.0/7.6 sign-in and workspace switching (src/app/login, src/components/shell/WorkspaceMenu.tsx).
 * Only emails that already have an active users row somewhere may sign in: no open sign-up.
 * Email links: one-time, 15 minutes, hashed at rest, deleted on use, sent only through the platform mailer (PBS_SMTP_*) or,
 * without it, the oldest organisation's mail setup (src/server/mailer.ts signInMailConfig). The reply is the same whether or not
 * the address can sign in, so the form can't be used to find out who has an account.
 */
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { clientIp } from "@/lib/forms";
import { escapeHtml } from "@/lib/html-export";
import { hashToken, isToken, MAGIC_LINK_MINUTES, newToken, normalizeEmail, WORKSPACE_COOKIE } from "@/lib/auth";
import { appOrigin } from "./app-url";
import { cookieOptions, endSession, memberships, startSession } from "./auth";
import { db, schema } from "./db";
import { deliver, emailReady, signInMailConfig } from "./mailer";
import { hit, sweep } from "./rate-limit";
import { getSignedInEmail, VIEW_AS_COOKIE } from "./session";

const { loginTokens, users, workspaces } = schema;
export type AuthReply = { ok: true; message?: string } | { ok: false; error: string };
const NO_WORKSPACE = "No workspace for this email yet; ask an admin to invite you.";
const LINK_SENT = "If that address can sign in, we sent a sign-in link. Check your email.";
const MAX_LIVE_LINKS = 3; // per address: a stranger asking for links can't invalidate yours, nor send you more than this many
const SLOW_DOWN = "Too many sign-in attempts. Wait a minute and try again.";

/** Sign-in attempts: 5 a minute per address, 20 a minute per client IP (when TRUST_PROXY makes it knowable). */
async function allowed(email: string) {
  await sweep();
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const ip = clientIp(await headers());
  if (ip && (await hit(`login-ip:${hashToken(ip)}`, windowStart)) > 20) return false;
  return (await hit(`login:${hashToken(email)}`, windowStart)) <= 5;
}

export async function requestEmailLink(input: string): Promise<AuthReply> {
  const parsed = z.email().max(254).safeParse(normalizeEmail(String(input ?? "")));
  if (!parsed.success) return { ok: false, error: "Enter a valid email address." };
  const email = parsed.data;
  if (!(await allowed(email))) return { ok: false, error: SLOW_DOWN };
  const origin = await appOrigin(); // APP_URL, never the request's Host header (src/server/app-url.ts)
  if (!origin) return { ok: false, error: "Email sign-in needs APP_URL set on the server. Ask an admin." };
  const rows = await memberships(email);
  if (!rows.length) {
    if (process.env.NODE_ENV !== "production") console.info(`[pbs auth] no workspace for ${email}; no link sent.`);
    return { ok: true, message: LINK_SENT };
  }

  const token = newToken();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`login:${email}`}))`);
    await tx.delete(loginTokens).where(and(eq(loginTokens.email, email), sql`${loginTokens.expiresAt} <= now()`));
    const live = await tx.select({ id: loginTokens.id }).from(loginTokens).where(eq(loginTokens.email, email)).orderBy(asc(loginTokens.createdAt));
    const stale = live.slice(0, Math.max(0, live.length - (MAX_LIVE_LINKS - 1))).map((t) => t.id); // the oldest go, so three live ones remain with the new link
    if (stale.length) await tx.delete(loginTokens).where(inArray(loginTokens.id, stale));
    await tx.insert(loginTokens).values({ id: hashToken(token), email, expiresAt: new Date(Date.now() + MAGIC_LINK_MINUTES * 60_000) });
  });
  const url = `${origin}/login?t=${token}`;

  // Sent through the platform mailer (or the operator's own organisation), never a mail setup the recipient doesn't control. The outbox row is kept in the person's own organisation.
  const cfg = await signInMailConfig();
  const dev = process.env.NODE_ENV !== "production";
  if (emailReady(cfg)) {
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
      { workspaceId: rows[0].workspaceId, senderId: rows[0].id, itemRef: "login", redact: token },
    );
    if (cfg.mode === "log" && dev) console.info(`[pbs auth] sign-in link for ${email}: ${url}`);
    if (r?.status === "failed") {
      console.error(`[pbs auth] sign-in email to ${email} failed: ${r.error}`);
      if (dev) console.info(`[pbs auth] sign-in link for ${email}: ${url}`);
    }
    return { ok: true, message: LINK_SENT };
  }
  if (dev) {
    console.info(`[pbs auth] email isn't set up; sign-in link for ${email}: ${url}`);
    return { ok: true, message: "Email isn't set up, so the sign-in link is in the server log (development only)." };
  }
  // Said the same to everyone (an error only for real accounts would reveal who has one); the operator sees it here.
  console.error("[pbs auth] no mailer for sign-in links: set PBS_SMTP_HOST and PBS_SMTP_FROM (docs/sign-in.md).");
  return { ok: true, message: LINK_SENT };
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

import "server-only";
/*
 * Issues and emails a sign-in link, and reports what really happened. Two callers:
 *  - requestEmailLink (the public login form) maps every outcome to one generic reply, so it can't reveal who has an account;
 *  - inviteMembers (a signed-in inviter) shows the real outcome, so a link that couldn't be sent isn't silently lost.
 * Never return these statuses to the public form.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { clientIp } from "@/lib/forms";
import { escapeHtml } from "@/lib/html-export";
import { hashToken, MAGIC_LINK_MINUTES, newToken } from "@/lib/auth";
import { appOrigin } from "./app-url";
import { memberships } from "./auth";
import { db, schema } from "./db";
import { asSystem, withWorkspace } from "./db/tenant";
import { deliver, emailReady, signInMailConfig } from "./mailer";
import { hit, sweep } from "./rate-limit";
import { translator } from "@/i18n/translator";
import { localesFor } from "./recipient-words";

const { loginTokens } = schema;
const MAX_LIVE_LINKS = 3; // per address: a stranger asking for links can't invalidate yours, nor send you more than this many

export type SignInLinkResult = {
  status:
    | "sent" //       handed to the mailer and accepted
    | "failed" //     the mailer refused or errored
    | "no_mailer" //  no platform mailer / operator mail setup (production)
    | "dev_log" //    development without a mailer: the link is in the server log
    | "no_account" // the address has no active membership
    | "slow_down" //  rate limit
    | "no_origin"; // APP_URL unset
};

/** Sign-in attempts: 5 a minute per address, 20 a minute per client IP (when TRUST_PROXY makes it knowable). */
async function allowed(email: string) {
  await sweep();
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const ip = clientIp(await headers());
  if (ip && (await hit(`login-ip:${hashToken(ip)}`, windowStart)) > 20) return false;
  return (await hit(`login:${hashToken(email)}`, windowStart)) <= 5;
}

/**
 * `email` must already be normalised and validated. With `defer` (the public form), everything that depends on whether the
 * address has an account happens after the reply, so the reply's timing says nothing; the answer is then "sent" for any address.
 */
export async function issueSignInLink(email: string, defer?: (task: () => Promise<unknown>) => void): Promise<SignInLinkResult> {
  if (!(await allowed(email))) return { status: "slow_down" };
  const origin = await appOrigin(); // APP_URL, never the request's Host header (src/server/app-url.ts)
  if (!origin) return { status: "no_origin" };
  if (!defer) return send(email, origin);
  // Development without a mailer says so (the link is in the server log), for any address.
  if (process.env.NODE_ENV !== "production" && !emailReady(await signInMailConfig())) {
    await send(email, origin);
    return { status: "dev_log" };
  }
  defer(() => send(email, origin).catch((e) => console.error(`[pbs auth] sign-in link for ${email} failed: ${(e as Error).message}`)));
  return { status: "sent" };
}

async function send(email: string, origin: string): Promise<SignInLinkResult> {
  const rows = await memberships(email);
  if (!rows.length) {
    if (process.env.NODE_ENV !== "production") console.info(`[pbs auth] no workspace for ${email}; no link sent.`);
    return { status: "no_account" };
  }

  const token = newToken();
  await asSystem(() => db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`login:${email}`}))`);
    await tx.delete(loginTokens).where(and(eq(loginTokens.email, email), sql`${loginTokens.expiresAt} <= now()`));
    const live = await tx.select({ id: loginTokens.id }).from(loginTokens).where(eq(loginTokens.email, email)).orderBy(asc(loginTokens.createdAt));
    const stale = live.slice(0, Math.max(0, live.length - (MAX_LIVE_LINKS - 1))).map((t) => t.id); // the oldest go, so three live ones remain with the new link
    if (stale.length) await tx.delete(loginTokens).where(inArray(loginTokens.id, stale));
    await tx.insert(loginTokens).values({ id: hashToken(token), email, expiresAt: new Date(Date.now() + MAGIC_LINK_MINUTES * 60_000) });
  }));
  const url = `${origin}/login?t=${token}`;

  // Sent through the platform mailer (or the operator's own organisation), never a mail setup the recipient doesn't control. The outbox row is kept in the person's own organisation.
  const cfg = await signInMailConfig();
  const dev = process.env.NODE_ENV !== "production";
  if (emailReady(cfg)) {
    // 7.8 GP-1: the words and the outbox row belong to the person's organisation, not the inviter's.
    const locale = await withWorkspace(rows[0].workspaceId, () => localesFor(db, [rows[0].id]));
    const t = translator(locale(rows[0].id).language, "mail.signIn");
    const note = t("once", { minutes: String(MAGIC_LINK_MINUTES) });
    const [r] = await withWorkspace(rows[0].workspaceId, () => deliver(
      cfg,
      [
        {
          to: email,
          subject: t("subject"),
          text: t("text", { url, minutes: String(MAGIC_LINK_MINUTES) }),
          html: `<p>${escapeHtml(t("lead"))}</p><p><a href="${escapeHtml(url)}">${escapeHtml(t("button"))}</a></p><p style="color:#666">${escapeHtml(note)}</p>`,
        },
      ],
      { workspaceId: rows[0].workspaceId, senderId: rows[0].id, itemRef: "login", redact: token },
    ));
    if (cfg.mode === "log" && dev) console.info(`[pbs auth] sign-in link for ${email}: ${url}`);
    if (r?.status === "failed") {
      console.error(`[pbs auth] sign-in email to ${email} failed: ${r.error}`);
      if (dev) console.info(`[pbs auth] sign-in link for ${email}: ${url}`);
      return { status: "failed" };
    }
    return { status: "sent" };
  }
  if (dev) {
    console.info(`[pbs auth] email isn't set up; sign-in link for ${email}: ${url}`);
    return { status: "dev_log" };
  }
  console.error("[pbs auth] no mailer for sign-in links: set PBS_SMTP_HOST and PBS_SMTP_FROM (docs/sign-in.md).");
  return { status: "no_mailer" };
}

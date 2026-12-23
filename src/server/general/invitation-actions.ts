"use server";
/*
 * 7.8 GP-6, GP-7: bulk invite, the invitations list and its row actions, and the /invite/[token] landing. People are
 * only ever created by inviteInto (org.ts), so who may invite which role is decided there. Row actions are for owners
 * and admins, run under a row lock and write an audit line in the same transaction. The mailed link gives no access.
 */
import { and, count, desc, eq, inArray, isNull, ne, sql, gt } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { hashToken, isToken, newToken } from "@/lib/auth";
import { clientIp } from "@/lib/forms";
import { readGeneralSettings } from "@/lib/general-settings";
import { escapeHtml } from "@/lib/html-export";
import { expiresAt, resendCheck } from "@/lib/invitations/expiry";
import { maskEmail } from "@/lib/invitations/mask";
import { cleanMessage, parsePasteList, type RowStatus } from "@/lib/invitations/parse";
import { effectiveStatus, type InvitationStatus } from "@/lib/invitations/state";
import { ORG_ROLES, type OrgRole } from "@/lib/org";
import { readSecurity } from "@/lib/org-security";
import { inviteDomainAllows, UNSAFE_CHARS } from "@/lib/setup/domain";
import { appOrigin } from "../app-url";
import { db, schema } from "../db";
import { asSystem } from "../db/tenant";
import { deliver, emailConfig, emailReady, type EmailConfig } from "../mailer";
import { inviteInto, OrgRefusal } from "../org";
import { requireAdmin } from "../org-run";
import { AppError } from "../pages";
import { hit, sweep } from "../rate-limit";
import { getCurrentUser, getSignedInUser, type CurrentUser } from "../session";
import { issueSignInLink } from "../sign-in-link";
import { retryMail } from "./invitation-retry";
import { acceptInvitations, auditInvitation, endInvitation, expireFor, openedHere, type Invitation, type Q } from "./invitations";
import { translator } from "@/i18n/translator";
import { handleUserRemoved } from "../user-removed";
import { resolveUserLocale } from "@/lib/format";

const { invitations, invitationTeamspaces, outbox, users, workspaces, teamspaces, teamspaceMembers } = schema;

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function act<T extends object>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const out = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, ...out };
  } catch (e) {
    if (e instanceof AppError || e instanceof OrgRefusal) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}
const no = (message: string): never => {
  throw new AppError("FORBIDDEN", message);
};
const OPENED = "They have already opened this organisation. Change or deactivate them in Members.";

async function workspace(id: string, q: Pick<typeof db, "select"> = db) {
  const [ws] = await q.select({ name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, id));
  // The person invited has no account yet, so their mail is in the workspace's language.
  return { name: ws?.name ?? "PBS", settings: readGeneralSettings(ws?.settings), security: readSecurity(ws?.settings), language: resolveUserLocale(undefined, ws?.settings).language };
}

/* Mail ----------------------------------------------------------------------------------------------------------- */

type EmailStatus = Invitation["emailStatus"];
const oneLine = (s: string) => s.replace(new RegExp(UNSAFE_CHARS, "g"), " ");

/* The invitation link lands anywhere an admin types, and Cancel then Invite makes a new row, so the mail is limited
 * here, counted from the outbox. */
const MAILS_PER_SENDER_HOUR = 100;
const MAILS_PER_ADDRESS_DAY = 5;

/** Queues this organisation's invitation mailing until the transaction ends. Take it before any row lock. */
const mailLock = (tx: Q, workspaceId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invite-mail:${workspaceId}`}, 0))`);

/**
 * Refuses the whole call past a limit, else holds an outbox row for each mail so that a parallel call counts it
 * before it is sent. send() drops the row once the real one is written. Call under mailLock. Returns address -> id.
 */
async function holdMails(tx: Q, user: CurrentUser, emails: string[]) {
  if (!emails.length) return new Map<string, string>();
  const invitation = eq(outbox.itemRef, "invitation");
  const [{ n }] = await tx.select({ n: count() }).from(outbox).where(and(invitation, eq(outbox.senderId, user.id), gt(outbox.createdAt, new Date(Date.now() - 3600_000))));
  if (n + emails.length > MAILS_PER_SENDER_HOUR) no(`You can send ${MAILS_PER_SENDER_HOUR} invitation emails an hour. Try again later.`);
  const today = await tx.select({ to: outbox.to, n: count() }).from(outbox).where(and(invitation, eq(outbox.workspaceId, user.workspaceId), inArray(outbox.to, emails), gt(outbox.createdAt, new Date(Date.now() - 86_400_000)))).groupBy(outbox.to);
  const full = today.find((r) => r.n >= MAILS_PER_ADDRESS_DAY);
  if (full) no(`${full.to} has had ${MAILS_PER_ADDRESS_DAY} invitation emails today. Try again tomorrow.`);
  const rows = await tx
    .insert(outbox)
    .values(emails.map((to) => ({ workspaceId: user.workspaceId, senderId: user.id, to, subject: "Invitation", html: "", text: "", status: "failed" as const, error: "Not sent.", itemRef: "invitation" })))
    .returning({ id: outbox.id, to: outbox.to });
  return new Map(rows.map((r) => [r.to, r.id]));
}

/** Sends the invitation mail with the organisation's mail settings and records how it went. Never throws for mail. */
async function send(cfg: EmailConfig, user: CurrentUser, ws: { name: string; language: string }, inv: { id: string; email: string; message: string | null }, token: string, url: string, held?: string): Promise<EmailStatus> {
  let status: EmailStatus = "disabled";
  let again: (() => Promise<boolean>) | null = null;
  if (emailReady(cfg)) {
    const t = translator(ws.language, "mail.invitation");
    const names = { name: oneLine(user.name), organisation: oneLine(ws.name) };
    const lead = t("lead", names);
    const mail =
        {
          to: inv.email,
          subject: t("subject", names),
          text: `${lead}\n\n${inv.message ? `${inv.message}\n\n` : ""}${t("openAt", { url })}\n\n${t("signIn")}`,
          html: `<p>${escapeHtml(lead)}</p>${inv.message ? `<p>${escapeHtml(inv.message).replace(/\n/g, "<br>")}</p>` : ""}<p><a href="${escapeHtml(url)}">${escapeHtml(t("open"))}</a></p><p style="color:#666">${escapeHtml(t("signIn"))}</p>`,
        };
    const meta = { workspaceId: user.workspaceId, senderId: user.id, itemRef: "invitation", redact: token };
    const [r] = await deliver(cfg, [mail], meta);
    status = r?.status === "failed" ? "failed" : "sent";
    // The retries write "invitation-retry" rows, so they don't use up the hourly and daily invitation limits.
    if (r?.retry) again = async () => {
      // Only while this very link is still the invitation's and can still be opened.
      const [live] = await db.select({ id: invitations.id }).from(invitations).where(and(eq(invitations.id, inv.id), eq(invitations.tokenHash, hashToken(token)), eq(invitations.status, "pending"), gt(invitations.expiresAt, new Date())));
      if (!live) return false;
      // The settings as they are now: the server or password may have been fixed or changed, or Email switched off.
      const current = await emailConfig(user.workspaceId);
      if (!emailReady(current)) return false;
      const [next] = await deliver(current, [mail], { ...meta, itemRef: "invitation-retry" });
      if (next.status !== "failed") await db.update(invitations).set({ emailStatus: "sent", updatedAt: new Date() }).where(eq(invitations.id, inv.id));
      return Boolean(next.retry);
    };
    if (held) await db.delete(outbox).where(eq(outbox.id, held));
  }
  await db.update(invitations).set({ emailStatus: status, updatedAt: new Date() }).where(eq(invitations.id, inv.id));
  if (again) retryMail(again);
  return status;
}

/* Bulk invite ---------------------------------------------------------------------------------------------------- */

export type InviteRow = {
  input: string;
  email: string | null;
  name: string | null;
  status: Exclude<RowStatus, "ok"> | "invited" | "member" | "pending" | "deactivated" | "invalid" | "wrong_domain";
  invitationId?: string;
  link?: string;
  emailStatus?: EmailStatus;
  note?: string;
};

const createSchema = z.object({
  /** The pasted list: "a@b.com, Name <c@d.com>" … */
  text: z.string(),
  role: z.enum(ORG_ROLES).default("member"),
  teamIds: z.array(z.uuid()).max(200).default([]),
  teamspaceIds: z.array(z.uuid()).max(200).default([]),
  message: z.string().max(2000).optional(),
});

const PASTE_ERROR = { too_long: "That list is too long.", too_many: "Invite up to 50 people at a time.", empty: "Enter at least one email." } as const;

/** Anyone who may invite today. One result row per pasted address; a bad one never blocks the others. */
export async function createInvitations(input: z.input<typeof createSchema>): Promise<Result<{ rows: InviteRow[] }>> {
  return act(async () => {
    const user = await getCurrentUser();
    const v = createSchema.parse(input);
    const paste = parsePasteList(v.text);
    if (!paste.ok) return no(PASTE_ERROR[paste.error]);
    const message = cleanMessage(v.message);
    if (!message.ok) return no(message.reason === "message_too_long" ? "Keep the message to 500 characters." : "The message has characters that can't be sent.");
    const [cfg, origin, ws] = await Promise.all([emailConfig(user.workspaceId), appOrigin(), workspace(user.workspaceId)]);
    const rows: InviteRow[] = paste.rows.map((r) => ({
      input: r.input,
      email: r.email,
      name: r.name,
      status: r.status !== "ok" ? r.status : inviteDomainAllows(r.email!, ws.settings["workspace.googleDomain"], v.role) ? "invited" : "wrong_domain",
    }));
    const wanted = rows.filter((r) => r.status === "invited");
    const emails = wanted.map((r) => r.email!);
    const mails: { row: InviteRow; id: string; token: string }[] = [];
    const bare: InviteRow[] = []; // back again without an invitation record: the usual sign-in link

    let held = new Map<string, string>();

    await db.transaction(async (tx) => {
      await mailLock(tx, user.workspaceId);
      await expireFor(tx, user.workspaceId, emails);
      const waiting = emails.length ? (await tx.select({ email: invitations.email }).from(invitations).where(and(eq(invitations.workspaceId, user.workspaceId), inArray(invitations.email, emails), eq(invitations.status, "pending")))).map((r) => r.email) : [];
      // Also run with no addresses left: it is what refuses someone who may not invite.
      const results = await inviteInto(user, { emails, role: v.role, teamIds: v.teamIds, teamspaceIds: v.teamspaceIds }, tx);
      for (const row of wanted) {
        const status = results.find((r) => r.email === row.email)?.status ?? "invalid";
        row.status = status === "member" && waiting.includes(row.email!) ? "pending" : status;
        if (status !== "invited") continue;
        const here = and(eq(users.workspaceId, user.workspaceId), eq(users.email, row.email!));
        if (row.name) await tx.update(users).set({ name: row.name }).where(and(here, sql`${users.createdAt} = now()`));
        const token = newToken();
        const [inv] = await tx
          .update(invitations)
          .set({ tokenHash: hashToken(token), name: row.name, message: message.message, ...(emailReady(cfg) && origin ? { sendCount: 1, lastSentAt: new Date() } : {}) })
          .where(and(eq(invitations.workspaceId, user.workspaceId), eq(invitations.email, row.email!), eq(invitations.status, "pending"), sql`${invitations.createdAt} = now()`))
          .returning({ id: invitations.id });
        if (!inv) bare.push(row);
        else {
          row.invitationId = inv.id;
          if (origin) mails.push({ row, id: inv.id, token });
          else row.note = "APP_URL isn't set on this server, so there is no link. Ask your administrator.";
        }
      }
      // Past a limit this throws, which undoes everything above.
      if (emailReady(cfg)) held = await holdMails(tx, user, mails.map((m) => m.row.email!));
    });

    for (const m of mails) {
      m.row.link = `${origin}/invite/${m.token}`;
      m.row.emailStatus = await send(cfg, user, ws, { id: m.id, email: m.row.email!, message: message.message }, m.token, m.row.link, held.get(m.row.email!));
    }
    for (const row of bare) await issueSignInLink(row.email!);
    return { rows };
  });
}

/* The list and row actions --------------------------------------------------------------------------------------- */

export type InvitationListRow = {
  id: string;
  email: string;
  name: string | null;
  role: OrgRole;
  state: InvitationStatus;
  invitedBy: string | null;
  teamspaces: { id: string; name: string }[];
  message: string | null;
  expiresAt: string;
  createdAt: string;
  lastSentAt: string | null;
  sendCount: number;
  emailStatus: EmailStatus;
};

/** Owners and admins. A pending row past its date already reads as expired. Search is left to the screen. */
export async function listInvitations(filter: InvitationStatus | "all" = "all"): Promise<Result<{ rows: InvitationListRow[] }>> {
  return act(async () => {
    const user = await requireAdmin();
    const want = z.enum(["all", "pending", "accepted", "revoked", "expired"]).parse(filter);
    const found = await db
      .select({ inv: invitations, by: users.name })
      .from(invitations)
      .leftJoin(users, eq(users.id, invitations.invitedBy))
      .where(eq(invitations.workspaceId, user.workspaceId))
      .orderBy(desc(invitations.createdAt))
      .limit(1000); // ponytail: no paging; add a cursor past 1000 invitations
    const now = new Date();
    const rows = found.map((r) => ({ ...r, state: effectiveStatus(r.inv, now) })).filter((r) => want === "all" || r.state === want);
    const spaces = rows.length
      ? await db
          .select({ invitationId: invitationTeamspaces.invitationId, id: teamspaces.id, name: teamspaces.name })
          .from(invitationTeamspaces)
          .innerJoin(teamspaces, eq(teamspaces.id, invitationTeamspaces.teamspaceId))
          .where(inArray(invitationTeamspaces.invitationId, rows.map((r) => r.inv.id)))
      : [];
    return {
      rows: rows.map(({ inv, by, state }) => ({
        id: inv.id,
        email: inv.email,
        name: inv.name,
        role: inv.role as OrgRole,
        state,
        invitedBy: by,
        teamspaces: spaces.filter((s) => s.invitationId === inv.id).map((s) => ({ id: s.id, name: s.name })),
        message: inv.message,
        expiresAt: inv.expiresAt.toISOString(),
        createdAt: inv.createdAt.toISOString(),
        lastSentAt: inv.lastSentAt?.toISOString() ?? null,
        sendCount: inv.sendCount,
        emailStatus: inv.emailStatus,
      })),
    };
  }, false);
}

/**
 * The row, locked, in my organisation, with `role` as the person's role today (it may have changed in Members) and
 * `invitedRole` as recorded. Only an owner touches an owner's invitation, or that of someone who is now an owner.
 */
async function locked(tx: Q, user: CurrentUser, id: string) {
  const [inv] = await tx.select().from(invitations).where(and(eq(invitations.id, z.uuid().parse(id)), eq(invitations.workspaceId, user.workspaceId))).for("update");
  if (!inv) return no("That invitation doesn't exist.");
  const [person] = inv.userId ? await tx.select({ role: users.role }).from(users).where(and(eq(users.id, inv.userId), eq(users.workspaceId, user.workspaceId))).for("update") : [];
  const role: OrgRole = person?.role ?? inv.role;
  if ((inv.role === "owner" || role === "owner") && user.role !== "owner") no("Only owners can change an owner's invitation.");
  return { ...inv, role, invitedRole: inv.role };
}

/** Cancel: the person is deactivated, so their next sign-in is refused. */
export async function revokeInvitation(invitationId: string): Promise<Result> {
  return act(async () => {
    const user = await requireAdmin();
    const gone = await db.transaction(async (tx) => {
      const inv = await locked(tx, user, invitationId);
      if (effectiveStatus(inv, new Date()) !== "pending") no("Only a pending invitation can be cancelled.");
      if (await openedHere(tx, inv)) no(OPENED);
      await endInvitation(tx, inv, "revoked", user.id);
      return inv.userId;
    });
    // They may have signed in (and connected things) without opening a page: cleaned up like any deactivation.
    if (gone) {
      const [p] = await db.select({ active: users.active }).from(users).where(and(eq(users.id, gone), eq(users.workspaceId, user.workspaceId)));
      if (p && !p.active) await handleUserRemoved(user.workspaceId, gone);
    }
    return {};
  });
}

const patchSchema = z.object({
  role: z.enum(ORG_ROLES).optional(),
  teamspaceIds: z.array(z.uuid()).max(200).optional(),
  message: z.string().max(2000).optional(),
});

/** Edit a pending invitation. Changing between guest and the other roles is Cancel and invite again. */
export async function updateInvitation(invitationId: string, patch: z.input<typeof patchSchema>): Promise<Result> {
  return act(async () => {
    const user = await requireAdmin();
    const v = patchSchema.parse(patch);
    await db.transaction(async (tx) => {
      const inv = await locked(tx, user, invitationId);
      if (effectiveStatus(inv, new Date()) !== "pending" || !inv.userId) no("Only a pending invitation can be edited.");
      if (await openedHere(tx, inv)) no(OPENED);
      const userId = inv.userId!;
      const set: Partial<typeof invitations.$inferInsert> = { updatedAt: new Date() };

      // The dialog sends the invited role back when it wasn't touched: that never undoes a change made in Members.
      if (v.role && v.role !== inv.invitedRole) {
        if (v.role !== inv.role) {
          if (v.role === "guest" || inv.role === "guest") no("To change between guest and member, cancel and invite again.");
          if (v.role === "owner" && user.role !== "owner") no("Only owners can make someone owner.");
          const domain = (await workspace(user.workspaceId, tx)).settings["workspace.googleDomain"];
          if (!inviteDomainAllows(inv.email, domain, v.role)) no(`Use an address at ${domain}.`);
          await tx.update(users).set({ role: v.role, customRoleId: null }).where(and(eq(users.id, userId), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
        }
        set.role = v.role;
      }
      if (v.message !== undefined) {
        const m = cleanMessage(v.message);
        if (!m.ok) no("Keep the message to 500 characters of plain text.");
        else set.message = m.message;
      }
      if (v.teamspaceIds) {
        const want = [...new Set(v.teamspaceIds)];
        const live = want.length ? await tx.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), inArray(teamspaces.id, want))) : [];
        if (live.length !== want.length) no("Pick teamspaces from this organisation.");
        const had = (await tx.select({ id: invitationTeamspaces.teamspaceId }).from(invitationTeamspaces).where(eq(invitationTeamspaces.invitationId, inv.id))).map((r) => r.id);
        const gone = had.filter((id) => !want.includes(id));
        const added = want.filter((id) => !had.includes(id));
        if (gone.length) {
          // They have never been in, so taking a teamspace back takes the membership too; default teamspaces stay.
          await tx.delete(teamspaceMembers).where(and(eq(teamspaceMembers.userId, userId), eq(teamspaceMembers.role, "member"), inArray(teamspaceMembers.teamspaceId, tx.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, gone), eq(teamspaces.isDefault, false))))));
          await tx.delete(invitationTeamspaces).where(and(eq(invitationTeamspaces.invitationId, inv.id), inArray(invitationTeamspaces.teamspaceId, gone)));
        }
        if (added.length) {
          const [last] = await tx.select({ p: sql<string | null>`max(${teamspaceMembers.sidebarPosition} collate "C")` }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, userId));
          let p = last?.p ?? null;
          await tx.insert(teamspaceMembers).values(added.map((teamspaceId) => ({ teamspaceId, userId, role: "member" as const, sidebarPosition: (p = generateKeyBetween(p, null)) }))).onConflictDoNothing();
          await tx.insert(invitationTeamspaces).values(added.map((teamspaceId) => ({ invitationId: inv.id, teamspaceId }))).onConflictDoNothing();
        }
      }
      await tx.update(invitations).set(set).where(eq(invitations.id, inv.id));
      await auditInvitation(tx, inv, "updated", user.id, { role: set.role ?? inv.role, ...(v.teamspaceIds ? { teamspaceIds: v.teamspaceIds } : {}) });
    });
    return {};
  });
}

/** A new link and a new expiry, mailed again: 5 sends, one a minute. Brings an expired invitation back. */
export async function resendInvitation(invitationId: string): Promise<Result<{ link: string; emailStatus: EmailStatus }>> {
  return act(async () => {
    const user = await requireAdmin();
    const [cfg, origin, ws] = await Promise.all([emailConfig(user.workspaceId), appOrigin(), workspace(user.workspaceId)]);
    if (!origin) return no("APP_URL isn't set on this server. Ask your administrator.");
    const token = newToken();
    let held = new Map<string, string>();
    const inv = await db.transaction(async (tx) => {
      await mailLock(tx, user.workspaceId);
      const inv = await locked(tx, user, invitationId);
      const now = new Date();
      const check = resendCheck(inv, now);
      if (!check.ok) no(check.reason === "too_soon" ? "Just sent. Try again in a minute." : check.reason === "too_many" ? "This invitation has been sent 5 times. Cancel it and invite again." : "This invitation is closed. Invite them again.");
      if (await openedHere(tx, inv)) no(OPENED);
      const [person] = inv.userId ? await tx.select({ active: users.active, removedAt: users.removedAt }).from(users).where(and(eq(users.id, inv.userId), eq(users.workspaceId, user.workspaceId))) : [];
      if (!person || person.removedAt) no("They were removed. Invite them again.");
      if (effectiveStatus(inv, now) === "expired") {
        const [newer] = await tx.select({ id: invitations.id }).from(invitations).where(and(eq(invitations.workspaceId, user.workspaceId), eq(invitations.email, inv.email), ne(invitations.id, inv.id), gt(invitations.createdAt, sql`(select created_at from invitations where id = ${inv.id})`))).limit(1);
        if (newer) no("They have been invited again since. Use the newer invitation.");
        // Sending it again lets them in again, so today's rules apply.
        if (inv.role === "guest" && !ws.security.allowGuests) no("Guests are turned off for this organisation. An owner can turn them on in Security.");
        const domain = ws.settings["workspace.googleDomain"];
        if (!inviteDomainAllows(inv.email, domain, inv.role as OrgRole)) no(`Use an address at ${domain}.`);
        await tx.update(users).set({ active: true }).where(and(eq(users.id, inv.userId!), eq(users.workspaceId, user.workspaceId)));
      } else if (!person!.active) no("They are deactivated. Reactivate them in Members first.");
      await tx
        .update(invitations)
        .set({ status: "pending", tokenHash: hashToken(token), expiresAt: expiresAt(ws.settings["invites.expiryDays"], now), lastSentAt: now, sendCount: inv.sendCount + 1, updatedAt: now })
        .where(eq(invitations.id, inv.id));
      await auditInvitation(tx, inv, "resent", user.id);
      if (emailReady(cfg)) held = await holdMails(tx, user, [inv.email]);
      return inv;
    });
    const link = `${origin}/invite/${token}`;
    return { link, emailStatus: await send(cfg, user, ws, inv, token, link, held.get(inv.email)) };
  });
}

/** "Copy link" on a row: only the hash is kept, so this makes a new link and ends the old one. */
export async function copyInvitationLink(invitationId: string): Promise<Result<{ link: string }>> {
  return act(async () => {
    const user = await requireAdmin();
    const origin = await appOrigin();
    if (!origin) return no("APP_URL isn't set on this server. Ask your administrator.");
    const token = newToken();
    await db.transaction(async (tx) => {
      const inv = await locked(tx, user, invitationId);
      if (effectiveStatus(inv, new Date()) !== "pending") no("Only a pending invitation has a link. Resend it first.");
      await tx.update(invitations).set({ tokenHash: hashToken(token), updatedAt: new Date() }).where(eq(invitations.id, inv.id));
      await auditInvitation(tx, inv, "link_copied", user.id);
    });
    return { link: `${origin}/invite/${token}` };
  });
}

/* The landing page ----------------------------------------------------------------------------------------------- */

export type InvitationLanding =
  | { state: "open"; organisation: string; inviter: string | null; email: string }
  /** Unknown, used, cancelled and expired all answer this. */
  | { state: "invalid" }
  | { state: "slow_down" };

const findByToken = async (token: unknown) => {
  if (!isToken(token)) return null;
  const [row] = await asSystem(() => db
    .select({ inv: invitations, organisation: workspaces.name, inviter: users.name })
    .from(invitations)
    .innerJoin(workspaces, and(eq(workspaces.id, invitations.workspaceId), isNull(workspaces.deletedAt)))
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(eq(invitations.tokenHash, hashToken(token))));
  return row && effectiveStatus(row.inv, new Date()) === "pending" ? row : null;
};

export async function getInvitationLanding(token: string): Promise<InvitationLanding> {
  // gate: public (the landing page before sign-in; rate-limited, and the address is masked)
  await sweep();
  const ip = clientIp(await headers());
  // Without a trusted proxy the address is unknown: one bucket per link, so a stranger can't slow everyone down.
  if (!ip && !isToken(token)) return { state: "invalid" };
  const hits = await hit(ip ? `invite-ip:${hashToken(ip)}` : `invite-link:${hashToken(token)}`, new Date(Math.floor(Date.now() / 60_000) * 60_000));
  if (hits > 30) return { state: "slow_down" };
  const row = await findByToken(token);
  return row ? { state: "open", organisation: row.organisation, inviter: row.inviter, email: maskEmail(row.inv.email) } : { state: "invalid" };
}

async function requireSignedIn() {
  return (await getSignedInUser()) ?? no("Sign in with the invited email first.");
}

/** For someone already signed in who opens their link. Signed in as anyone else, it reads as no such invitation. */
export async function acceptInvitation(token: string): Promise<Result<{ workspaceId: string }>> {
  return act(async () => {
    const me = await requireSignedIn();
    const row = await findByToken(token);
    if (!row || row.inv.email !== me.email) return no("This invitation isn't available.");
    if ((await acceptInvitations(me.email)) === "retry") no("That didn't finish. Try again.");
    return { workspaceId: row.inv.workspaceId };
  });
}

"use server";
/*
 * 7.8 GP-6, GP-7: bulk invite, the invitations list and its row actions, and the /invite/[token] landing. People are
 * only ever created by inviteInto (org.ts), so who may invite which role is decided there. Row actions are for owners
 * and admins, run under a row lock and write an audit line in the same transaction. The mailed link gives no access.
 */
import { and, desc, eq, inArray, isNull, ne, sql, gt } from "drizzle-orm";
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
import { deliver, emailConfig, emailReady, type EmailConfig } from "../mailer";
import { inviteInto, OrgRefusal } from "../org";
import { requireAdmin } from "../org-run";
import { AppError } from "../pages";
import { hit, sweep } from "../rate-limit";
import { getCurrentUser, getSignedInUser, type CurrentUser } from "../session";
import { issueSignInLink } from "../sign-in-link";
import { acceptInvitations, auditInvitation, endInvitation, expireFor, hasSignedIn, type Invitation, type Q } from "./invitations";
import { translator } from "@/i18n/translator";
import { resolveUserLocale } from "@/lib/format";

const { invitations, invitationTeamspaces, users, workspaces, teamspaces, teamspaceMembers } = schema;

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
const SIGNED_IN = "They have already signed in. Change or deactivate them in Members.";

async function workspace(id: string, q: Pick<typeof db, "select"> = db) {
  const [ws] = await q.select({ name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, id));
  // The person invited has no account yet, so their mail is in the workspace's language.
  return { name: ws?.name ?? "PBS", settings: readGeneralSettings(ws?.settings), security: readSecurity(ws?.settings), language: resolveUserLocale(undefined, ws?.settings).language };
}

/* Mail ----------------------------------------------------------------------------------------------------------- */

type EmailStatus = Invitation["emailStatus"];
const oneLine = (s: string) => s.replace(new RegExp(UNSAFE_CHARS, "g"), " ");

/** Sends the invitation mail with the organisation's mail settings and records how it went. Never throws for mail. */
async function send(cfg: EmailConfig, user: CurrentUser, ws: { name: string; language: string }, inv: { id: string; email: string; message: string | null }, token: string, url: string): Promise<EmailStatus> {
  let status: EmailStatus = "disabled";
  if (emailReady(cfg)) {
    const t = translator(ws.language, "mail.invitation");
    const names = { name: oneLine(user.name), organisation: oneLine(ws.name) };
    const lead = t("lead", names);
    const [r] = await deliver(
      cfg,
      [
        {
          to: inv.email,
          subject: t("subject", names),
          text: `${lead}\n\n${inv.message ? `${inv.message}\n\n` : ""}${t("openAt", { url })}\n\n${t("signIn")}`,
          html: `<p>${escapeHtml(lead)}</p>${inv.message ? `<p>${escapeHtml(inv.message).replace(/\n/g, "<br>")}</p>` : ""}<p><a href="${escapeHtml(url)}">${escapeHtml(t("open"))}</a></p><p style="color:#666">${escapeHtml(t("signIn"))}</p>`,
        },
      ],
      { workspaceId: user.workspaceId, senderId: user.id, itemRef: "invitation", redact: token },
    );
    status = r?.status === "failed" ? "failed" : "sent";
  }
  await db.update(invitations).set({ emailStatus: status, updatedAt: new Date() }).where(eq(invitations.id, inv.id));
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

    await db.transaction(async (tx) => {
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
    });

    for (const m of mails) {
      m.row.link = `${origin}/invite/${m.token}`;
      m.row.emailStatus = await send(cfg, user, ws, { id: m.id, email: m.row.email!, message: message.message }, m.token, m.row.link);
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

/** The row, locked, in my organisation. Only an owner touches an owner's invitation. */
async function locked(tx: Q, user: CurrentUser, id: string) {
  const [inv] = await tx.select().from(invitations).where(and(eq(invitations.id, z.uuid().parse(id)), eq(invitations.workspaceId, user.workspaceId))).for("update");
  if (!inv) return no("That invitation doesn't exist.");
  if (inv.role === "owner" && user.role !== "owner") no("Only owners can change an owner's invitation.");
  return inv;
}

/** Cancel: the person is deactivated, so their next sign-in is refused. */
export async function revokeInvitation(invitationId: string): Promise<Result> {
  return act(async () => {
    const user = await requireAdmin();
    await db.transaction(async (tx) => {
      const inv = await locked(tx, user, invitationId);
      if (effectiveStatus(inv, new Date()) !== "pending") no("Only a pending invitation can be cancelled.");
      if (await hasSignedIn(tx, inv)) no(SIGNED_IN);
      await endInvitation(tx, inv, "revoked", user.id);
    });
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
      if (await hasSignedIn(tx, inv)) no(SIGNED_IN);
      const userId = inv.userId!;
      const set: Partial<typeof invitations.$inferInsert> = { updatedAt: new Date() };

      if (v.role && v.role !== inv.role) {
        if (v.role === "guest" || inv.role === "guest") no("To change between guest and member, cancel and invite again.");
        if (v.role === "owner" && user.role !== "owner") no("Only owners can make someone owner.");
        const domain = (await workspace(user.workspaceId, tx)).settings["workspace.googleDomain"];
        if (!inviteDomainAllows(inv.email, domain, v.role)) no(`Use an address at ${domain}.`);
        await tx.update(users).set({ role: v.role, customRoleId: null }).where(and(eq(users.id, userId), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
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
      await auditInvitation(tx, inv, "updated", user.id, { role: v.role ?? inv.role, ...(v.teamspaceIds ? { teamspaceIds: v.teamspaceIds } : {}) });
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
    const inv = await db.transaction(async (tx) => {
      const inv = await locked(tx, user, invitationId);
      const now = new Date();
      const check = resendCheck(inv, now);
      if (!check.ok) no(check.reason === "too_soon" ? "Just sent. Try again in a minute." : check.reason === "too_many" ? "This invitation has been sent 5 times. Cancel it and invite again." : "This invitation is closed. Invite them again.");
      if (await hasSignedIn(tx, inv)) no(SIGNED_IN);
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
      return inv;
    });
    const link = `${origin}/invite/${token}`;
    return { link, emailStatus: await send(cfg, user, ws, inv, token, link) };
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
  const [row] = await db
    .select({ inv: invitations, organisation: workspaces.name, inviter: users.name })
    .from(invitations)
    .innerJoin(workspaces, and(eq(workspaces.id, invitations.workspaceId), isNull(workspaces.deletedAt)))
    .leftJoin(users, eq(users.id, invitations.invitedBy))
    .where(eq(invitations.tokenHash, hashToken(token)));
  return row && effectiveStatus(row.inv, new Date()) === "pending" ? row : null;
};

export async function getInvitationLanding(token: string): Promise<InvitationLanding> {
  // gate: public (the landing page before sign-in; rate-limited, and the address is masked)
  await sweep();
  const ip = clientIp(await headers());
  const hits = await hit(ip ? `invite-ip:${hashToken(ip)}` : "invite-all", new Date(Math.floor(Date.now() / 60_000) * 60_000));
  if (hits > (ip ? 30 : 300)) return { state: "slow_down" };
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
    await acceptInvitations(me.email);
    return { workspaceId: row.inv.workspaceId };
  });
}

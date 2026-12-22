"use server";
/*
 * 7.6 AC-8 "Add client" (People ▸ Clients): a guest with a client company, invited by email, with optional pages shared in the
 * same step. Owners and admins only, and only where the organisation allows guests. Signing in is the one-time link, which is
 * tied to the email (no password, no code). At most 50 invitations a day per admin. The pages go through share-actions' invite,
 * so the level cap, the client maximum, the 200-share cap and include-subpages are the same rules as in the Share dialog.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { normalizeEmail } from "@/lib/auth";
import { LEVELS } from "@/lib/access";
import { isInviteEmail } from "@/lib/org-invite";
import { readSecurity } from "@/lib/org-security";
import { writeAudit } from "./audit";
import { plainName, runClient } from "./client-run";
import { db, schema } from "./db";
import { recordInvitations } from "./general/invitations";
import { requireAdmin } from "./org-run";
import { AppError } from "./pages";
import { invite } from "./share-actions";
import { issueSignInLink } from "./sign-in-link";
import { translator } from "@/i18n/translator";
import { localesFor } from "./recipient-words";

const { clientCompanies, users, auditLog, notifications, workspaces } = schema;
const MAX_CLIENT_INVITES_PER_DAY = 50;

const input = z.object({
  email: z.string().max(320),
  name: plainName(80, "Enter a name.").optional(),
  company: z.union([z.object({ id: z.uuid() }), z.object({ name: plainName(80, "Give the company a name.") })]).optional(), // Aman 22 Dec: the company is optional
  pages: z
    .array(z.object({ pageId: z.uuid(), level: z.enum(LEVELS), includeSubpages: z.boolean().optional(), clientActions: z.array(z.enum(["comment", "approve", "forms"])).max(3).optional() }))
    .max(20)
    .default([]),
});

export type AddClientResult = {
  status: "invited" | "member" | "deactivated" | "invalid";
  /** Why the sign-in link wasn't sent, shown only to the admin who invited. */
  note?: string;
  pages: { pageId: string; ok: boolean; error?: string }[];
};

const LINK_NOT_SENT = {
  failed: "the email couldn't be delivered. They can ask for a link on the sign-in page.",
  no_mailer: "email sign-in isn't set up on this server. Ask your administrator.",
  no_origin: "APP_URL isn't set on this server. Ask your administrator.",
  slow_down: "too many sign-in emails for this address just now. They can ask for a link on the sign-in page in a minute.",
} as const;

export async function addClient(raw: z.input<typeof input>) {
  return runClient(async (): Promise<AddClientResult> => {
    const user = await requireAdmin();
    const v = input.parse(raw);
    const email = normalizeEmail(v.email);
    if (!isInviteEmail(email)) return { status: "invalid", pages: [] };
    const [ws] = await db.select({ settings: workspaces.settings, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
    if (!readSecurity(ws?.settings).allowGuests) throw new AppError("FORBIDDEN", "Guests are turned off for this organisation. An owner can turn them on in Security.");

    const made = await db.transaction(async (tx) => {
      // One invitation at a time per admin, so two tabs can't both slip under the daily cap.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`client-invite:${user.id}`}))`);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(and(eq(auditLog.actorId, user.id), eq(auditLog.action, "client.invite"), gt(auditLog.createdAt, sql`now() - interval '24 hours'`)));
      if (n >= MAX_CLIENT_INVITES_PER_DAY) throw new AppError("LIMIT", `You can invite ${MAX_CLIENT_INVITES_PER_DAY} clients a day. Try again tomorrow.`);

      const [existing] = await tx.select({ active: users.active, removedAt: users.removedAt }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.email, email)));
      if (existing) return { status: existing.removedAt || !existing.active ? ("deactivated" as const) : ("member" as const) };

      let companyId: string | null = null;
      if (!v.company) {
        // no company: a plain guest, which is a client all the same
      } else if ("id" in v.company) {
        const [c] = await tx.select({ id: clientCompanies.id }).from(clientCompanies).where(and(eq(clientCompanies.id, v.company.id), eq(clientCompanies.workspaceId, user.workspaceId)));
        if (!c) throw new AppError("NOT_FOUND", "That company isn't available.");
        companyId = c.id;
      } else {
        const company = v.company.name;
        await tx.insert(clientCompanies).values({ workspaceId: user.workspaceId, name: company, createdBy: user.id }).onConflictDoNothing();
        const [c] = await tx.select({ id: clientCompanies.id }).from(clientCompanies).where(and(eq(clientCompanies.workspaceId, user.workspaceId), sql`lower(${clientCompanies.name}) = lower(${company})`));
        companyId = c.id;
      }
      // A client is a guest with a company: no teamspaces, no default teamspaces.
      const [row] = await tx.insert(users).values({ workspaceId: user.workspaceId, email, name: v.name ?? email.split("@")[0], role: "guest", clientCompanyId: companyId }).onConflictDoNothing().returning({ id: users.id });
      if (!row) return { status: "member" as const }; // invited by someone else a moment ago
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "client.invite", targetType: "user", targetId: row.id, targetLabel: email, detail: { companyId, pages: v.pages.length } });
      await recordInvitations(user, [row.id], { role: "guest", teamspaceIds: [] }, tx); // 7.8 GP-6 (guests have no domain limit)
      return { status: "invited" as const, id: row.id };
    });
    if (made.status !== "invited") return { status: made.status, pages: [] };

    const pages: AddClientResult["pages"] = [];
    for (const p of v.pages) {
      const r = await invite(p.pageId, { principals: [{ kind: "user", id: made.id }], level: p.level, includeSubpages: p.includeSubpages, clientActions: p.clientActions });
      pages.push(r.ok ? { pageId: p.pageId, ok: true } : { pageId: p.pageId, ok: false, error: r.error });
    }
    const first = pages.find((p) => p.ok);
    if (first) {
      const locale = await localesFor(db, [made.id]); // a new client has chosen nothing: the workspace's language
      const t = translator(locale(made.id).language, "server.client");
      await db
        .insert(notifications)
        .values({ workspaceId: user.workspaceId, userId: made.id, actorId: user.id, pageId: first.pageId, kind: "client_invited", sourceId: `client_invited:${made.id}`, detail: { subject: t("invited", { name: user.name, organisation: ws?.name ?? "PBS" }), href: `/p/${first.pageId}` } as never })
        .onConflictDoNothing();
    }

    const link = await issueSignInLink(email);
    const why = LINK_NOT_SENT[link.status as keyof typeof LINK_NOT_SENT];
    return { status: "invited", ...(why ? { note: `The sign-in link wasn't sent: ${why}` } : {}), pages };
  });
}

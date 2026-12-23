"use server";
/*
 * 7.7 SN-7, SN-13: a person's own alert and digest preferences. Everything works on the signed-in person's row; no argument names
 * another person, and a patch that tries (an unknown key such as userId) is refused whole. The row is created on first read with the
 * PRD defaults. "Never" is stored as 0 minutes (the column is NOT NULL) and shown as null.
 * unsubscribeDigest is the one public door: a signed link from a digest email, no sign-in.
 */
import { canManageOrg } from "@/lib/org";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_DIGEST_HOUR, digestWindow, verifyDigestToken, type Digest } from "@/lib/notify/digest";
import { CATEGORIES, DEFAULT_CHOICES, resolveChoices, type CategoryChoices } from "@/lib/notify/categories";
import { validEmailDelay } from "@/lib/notify/delivery";
import { oneLine } from "@/lib/send";
import { buildDigest, orgMail } from "../../server/email-send";
import { sendMail } from "./mail-transport-shared";
import { db, schema } from "./db";
import { AppError } from "./pages";
import { getPlatformSettings } from "./platform-settings";
import { getCurrentUser } from "./session";
import { translator } from "@/i18n/translator";
import { escapeHtml } from "@/lib/html-export";
import { localesFor } from "./recipient-words";
import { asSystem } from "./db/tenant";

const prefs = schema.notificationPreferences;

export type NotificationPrefs = {
  categories: CategoryChoices;
  /** Minutes (15, 30, 60, 120) or null for Never. */
  emailDelayMinutes: number | null;
  digestEnabled: boolean;
  digestHour: number;
  digestWeekdaysOnly: boolean;
  pushHideTitles: boolean;
  /** False while the organisation's email is off or not set up: the page says "Email isn't set up. Ask an Admin." */
  emailAvailable: boolean;
};

const choice = z.strictObject({ push: z.boolean(), email: z.boolean() }).partial();
const patchSchema = z
  .strictObject({
    categories: z.strictObject({ mention: choice, assignment: choice, review: choice, comment: choice, reminder: choice, meeting: choice, update: choice, system: choice }).partial(),
    emailDelayMinutes: z.number().nullable().refine(validEmailDelay, "Pick 15 minutes, 30 minutes, 1 hour, 2 hours or Never."),
    digestEnabled: z.boolean(),
    digestHour: z.number().int().min(0).max(23),
    digestWeekdaysOnly: z.boolean(),
    pushHideTitles: z.boolean(),
  })
  .partial();
export type NotificationPrefsPatch = z.input<typeof patchSchema>;

async function ensureRow(user: { id: string; workspaceId: string }) {
  const delay = (await getPlatformSettings(user.workspaceId)).defaultEmailDelayMinutes;
  await db.insert(prefs).values({ userId: user.id, emailDelayMinutes: delay, digestHour: DEFAULT_DIGEST_HOUR, digestWeekdaysOnly: true }).onConflictDoNothing({ target: prefs.userId });
  const [row] = await db.select().from(prefs).where(eq(prefs.userId, user.id));
  return row!;
}

async function view(user: { id: string; workspaceId: string }): Promise<NotificationPrefs> {
  const row = await ensureRow(user);
  const org = await orgMail(db.$client, user.workspaceId);
  return {
    categories: resolveChoices(row.categories),
    emailDelayMinutes: row.emailDelayMinutes === 0 ? null : row.emailDelayMinutes,
    digestEnabled: row.digestEnabled,
    digestHour: row.digestHour,
    digestWeekdaysOnly: row.digestWeekdaysOnly,
    pushHideTitles: row.pushHideTitles,
    emailAvailable: org.enabled,
  };
}

export async function getNotificationPreferences(): Promise<NotificationPrefs> {
  return view(await getCurrentUser());
}

export async function updateNotificationPreferences(patch: NotificationPrefsPatch): Promise<NotificationPrefs> {
  const user = await getCurrentUser();
  const parsed = patchSchema.safeParse(patch);
  if (!parsed.success) throw new AppError("VALIDATION", parsed.error.issues[0]?.message ?? "Those preferences aren't valid.");
  const p = parsed.data;
  const row = await ensureRow(user);
  const set: Partial<typeof prefs.$inferInsert> = { updatedAt: new Date() };
  if (p.categories) {
    const merged = resolveChoices(row.categories);
    for (const c of CATEGORIES) merged[c] = { ...merged[c], ...p.categories[c] };
    set.categories = merged;
  }
  if (p.emailDelayMinutes !== undefined) set.emailDelayMinutes = p.emailDelayMinutes ?? 0;
  if (p.digestEnabled !== undefined) set.digestEnabled = p.digestEnabled;
  if (p.digestHour !== undefined) set.digestHour = p.digestHour;
  if (p.digestWeekdaysOnly !== undefined) set.digestWeekdaysOnly = p.digestWeekdaysOnly;
  if (p.pushHideTitles !== undefined) set.pushHideTitles = p.pushHideTitles;
  await db.update(prefs).set(set).where(eq(prefs.userId, user.id));
  return view(user);
}

/** Back to the PRD defaults (the workspace's default delay). The digest's unsubscribe epoch is kept, so old links stay dead. */
export async function resetNotificationPreferences(): Promise<NotificationPrefs> {
  const user = await getCurrentUser();
  const delay = (await getPlatformSettings(user.workspaceId)).defaultEmailDelayMinutes;
  await ensureRow(user);
  await db.update(prefs).set({ categories: {}, emailDelayMinutes: delay, digestEnabled: false, digestHour: DEFAULT_DIGEST_HOUR, digestWeekdaysOnly: true, pushHideTitles: false, updatedAt: new Date() }).where(eq(prefs.userId, user.id));
  return view(user);
}

/** What today's digest would hold, built now for the signed-in person. Sends nothing and moves nothing. */
export async function previewDigest(): Promise<{ digest: Digest | null; since: string; until: string }> {
  const user = await getCurrentUser();
  const row = await ensureRow(user);
  const { since, until } = digestWindow(row.lastDigestAt, new Date());
  const locale = await localesFor(db, [user.id]);
  const digest = await buildDigest(db.$client, { id: user.id, workspace_id: user.workspaceId }, since, until, translator(locale(user.id).language, "mail.digest"));
  return { digest, since: since.toISOString(), until: until.toISOString() };
}

/** Send test email: one email to the person's own address through the organisation's Email setting. Six an hour. */
export async function sendTestEmail(): Promise<{ status: "sent" | "logged" }> {
  const user = await getCurrentUser();
  const org = await orgMail(db.$client, user.workspaceId);
  if (!org.enabled) throw new AppError("FORBIDDEN", "Email isn't set up. Ask an Admin.");
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.outbox).where(sql`${schema.outbox.senderId} = ${user.id} and ${schema.outbox.itemRef} like 'test:%' and ${schema.outbox.createdAt} > now() - interval '1 hour'`);
  if ((r?.n ?? 0) >= 6) throw new AppError("LIMIT", "Too many test emails. Try again later.");
  const locale = await localesFor(db, [user.id]);
  const t = translator(locale(user.id).language, "mail.test");
  const subject = oneLine(t("subject"));
  const mail = { to: user.email, subject, text: t("body"), html: `<p>${escapeHtml(t("body"))}</p>` };
  const res = await sendMail(org.cfg, mail);
  await db.insert(schema.outbox).values({ workspaceId: user.workspaceId, senderId: user.id, to: mail.to, subject, html: mail.html, text: mail.text, status: res.status, error: res.error, itemRef: `test:${Date.now()}`, sentAt: res.status === "failed" ? null : new Date() });
  // The mail server's own answer can name the server and its sign-in: owners and admins only.
  if (res.status === "failed") throw new AppError("VALIDATION", (canManageOrg(user.role) && res.error) || "The email couldn't be sent.");
  return { status: res.status };
}

/**
 * The digest email's one-click link. Public by design: the signature (HMAC over the person and an epoch, compared in constant time
 * by verifyDigestToken) is the proof. The epoch is compared and bumped in one UPDATE, so a replayed link does nothing and a link
 * from before a later unsubscribe is dead.
 */
export async function unsubscribeDigest(token: string): Promise<{ ok: boolean }> {
  // gate: public (signed token)
  const v = verifyDigestToken(String(token ?? ""), process.env.APP_SECRET ?? "");
  if (!v) return { ok: false };
  const done = await asSystem(() => db.update(prefs).set({ digestEnabled: false, digestUnsubEpoch: sql`${prefs.digestUnsubEpoch} + 1`, updatedAt: new Date() }).where(sql`${prefs.userId} = ${v.userId} and ${prefs.digestUnsubEpoch} = ${v.epoch}`).returning({ id: prefs.id }));
  return { ok: done.length > 0 };
}

export async function defaultNotificationChoices(): Promise<CategoryChoices> {
  await getCurrentUser();
  return DEFAULT_CHOICES;
}

"use server";
/*
 * Send / Show to someone: the Send dialog's reads and writes (src/components/share/SendDialog.tsx), and
 * Settings ▸ Workspace ▸ Email. Rules shared with the dialog and tests live in src/lib/send.ts.
 * - Members always get an Inbox notification; an email too when email is set up and they haven't turned it off.
 * - Outside addresses get an email with the page's public link (view or comment, never edit).
 * - Access goes through the Share popover's own actions (invite, setGeneralAccess), so audit and checks match.
 * - "Open in my mail app" grants the same access and returns mailto: and Gmail links; PBS sends nothing.
 * - "Show to…" is an Inbox notification of kind "show", which pops up live in their app (src/components/shell/LiveToasts.tsx).
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { z } from "zod";
import { atLeast, isClient, rank, type Level } from "@/lib/access";
import { readSettings } from "@/lib/appearance";
import {
  accessNote,
  blockLines,
  bodyBlocks,
  composeLinks,
  excerpt,
  grantFor,
  isEmail,
  MAX_RECIPIENTS,
  oneLine,
  pageLines,
  parseRecipients,
  rateLimit,
  renderEmail,
  rowSnapshot,
  SEND_ACCESS,
  type SendAccess,
  type Snapshot,
} from "@/lib/send";
import { threadsOf } from "@/lib/threads";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import { deliver, emailConfig, emailConfigSchema, emailReady, sentLastHour, type EmailConfig } from "./mailer";
import { exportAllowed, EXPORT_OFF } from "./org-security";
import { AppError, emailFor, NOT_ALLOWED_DOWNLOAD, pageAccess } from "./pages";
import { liveLink } from "./public-share";
import { seal } from "./secret-box";
import { smtpSaveError } from "./smtp-host";
import { appOrigin } from "./app-url";
import { getCurrentUser, type CurrentUser } from "./session";
import { invite, setGeneralAccess } from "./share-actions";
import { translator } from "@/i18n/translator";
import { localesFor, perLanguage, workspaceLanguage } from "./recipient-words";
import { expiryDay } from "@/lib/access";
import { workspaceTimeZone } from "./views";

const { pages, pageDocs, users, workspaces, notifications, auditLog, outbox } = schema;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const target = z.object({ pageId: z.uuid(), blockId: z.string().regex(/^[\w-]{1,64}$/).optional(), threadId: z.string().max(64).optional(), hint: z.string().max(1500).optional() });
export type SendTarget = z.input<typeof target>;

/* What is being sent ----------------------------------------------------------------------------------- */

type Item = {
  kind: "page" | "table" | "row" | "block" | "comment";
  title: string;
  /** Path under the app origin: /p/<id>, with #<block> for a block. */
  path: string;
  /** Appended to a public link: "#<block>" or "". */
  hash: string;
  itemRef: string;
  snapshot: Snapshot;
  /** For the default subject. */
  excerpt: string;
  blockId?: string;
};

async function describe(user: CurrentUser, t: z.infer<typeof target>): Promise<{ item: Item; level: Level; page: typeof pages.$inferSelect }> {
  const a = await pageAccess(user, t.pageId);
  if (!a?.level || a.page.deletedAt || isClient(user)) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it."); // 7.6 AC-11: a client sends nothing (a comment snapshot would carry an internal thread)
  // Sending a page's content (snapshot, link) is like exporting it: the owner's download switch and the organisation's export rule apply.
  if (!a.canDownload) throw new AppError("FORBIDDEN", NOT_ALLOWED_DOWNLOAD);
  if (!(await exportAllowed(user))) throw new AppError("FORBIDDEN", EXPORT_OFF);
  const page = a.page;
  const title = page.title || "Untitled";
  const [doc] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, page.id));
  const blocks = () => {
    if (!doc?.state?.length) return [];
    const y = new Y.Doc();
    Y.applyUpdate(y, doc.state);
    return bodyBlocks(y);
  };
  const base = { title, path: `/p/${page.id}`, hash: "" };
  if (t.threadId) {
    const thread = threadsOf(doc?.state).find((x) => x.id === t.threadId);
    if (!thread) throw new AppError("NOT_FOUND", "That comment is gone.");
    const ids = [...new Set(thread.comments.map((c) => c.userId))].filter((u) => /^[0-9a-f-]{36}$/.test(u));
    const names = new Map(ids.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
    const who = (u: string) => (u.startsWith("visitor:") ? `${u.slice(8)} (visitor)` : (names.get(u) ?? "Someone"));
    const blockId = thread.metadata?.blockId;
    const lines = [...(thread.metadata?.quote ? [`On ${thread.metadata.quote}`] : []), ...thread.comments.slice(0, 8).map((c) => `${who(c.userId)}: ${c.text}`)];
    return {
      level: a.level,
      page,
      item: { ...base, kind: "comment", path: `/p/${page.id}?comments=1${blockId ? `#${blockId}` : ""}`, hash: blockId ? `#${blockId}` : "", itemRef: `comment:${page.id}/${thread.id}`, snapshot: { kind: "lines", lines }, excerpt: excerpt(thread.comments[0]?.text ?? ""), blockId },
    };
  }
  if (t.blockId) {
    const lines = blockLines(blocks(), t.blockId);
    const shown = lines.length ? lines : t.hint ? [t.hint] : [];
    return {
      level: a.level,
      page,
      item: { ...base, kind: "block", path: `/p/${page.id}#${t.blockId}`, hash: `#${t.blockId}`, itemRef: `block:${page.id}#${t.blockId}`, snapshot: { kind: "lines", lines: shown }, excerpt: excerpt(shown[0] ?? ""), blockId: t.blockId },
    };
  }
  if (page.kind === "database") {
    const rows = await db.select({ title: pages.title }).from(pages).where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`).limit(11);
    const lines = rows.slice(0, 10).map((r) => `• ${r.title || "Untitled"}`).concat(rows.length > 10 ? ["…"] : []);
    return { level: a.level, page, item: { ...base, kind: "table", itemRef: `page:${page.id}`, snapshot: { kind: "lines", lines }, excerpt: title } };
  }
  const [parent] = page.parentId ? await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, page.parentId)) : [];
  if (parent?.kind === "database") {
    // Title and link only, never cell values (rowSnapshot in src/lib/send.ts).
    return { level: a.level, page, item: { ...base, kind: "row", itemRef: `row:${page.id}`, snapshot: rowSnapshot(title), excerpt: title } };
  }
  return { level: a.level, page, item: { ...base, kind: "page", itemRef: `page:${page.id}`, snapshot: { kind: "lines", lines: pageLines(blocks()) }, excerpt: title } };
}

/** The words about a sent item, in one language. An untitled page was described as "Untitled" (describe), so that word is translated too. */
function sendWords(language: string) {
  const t = translator(language, "server.send");
  const title = (i: Item) => (i.title === "Untitled" ? t("untitled") : i.title);
  return {
    label: (i: Item) => t("item", { kind: i.kind, title: title(i) }),
    subject: (sender: string, i: Item) => oneLine((i.kind === "block" || i.kind === "comment") && i.excerpt ? t("about", { excerpt: i.excerpt }) : t("shared", { name: sender, title: title(i) })),
  };
}

/** Everyone active here. `masked`: what the person may see (a guest gets no one else's email); sending itself uses the real addresses. */
const people = (user: CurrentUser, masked = false) =>
  db.select({ id: users.id, name: users.name, email: masked ? emailFor(user) : users.email, settings: users.settings }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true))).orderBy(asc(users.name));

/* Reads ------------------------------------------------------------------------------------------------ */

/** Everything the Send dialog shows before anything is sent. */
export async function getSendContext(input: SendTarget) {
  return run(async () => {
    const user = await getCurrentUser();
    const t = target.parse(input);
    const [{ item, level }, list, cfg, link, sent, locale] = await Promise.all([describe(user, t), people(user, true), emailConfig(user.workspaceId), liveLink(t.pageId), sentLastHour(user.id), localesFor(db, [user.id])]);
    const access = readSettings(user.settings)["notifications.defaultAccess"] ?? "view";
    return {
      kind: item.kind,
      title: item.title,
      subject: sendWords(locale(user.id).language).subject(user.name, item),
      snapshot: item.snapshot,
      path: item.path,
      canGrant: level === "full",
      myLevel: level,
      publicLink: (link?.level as "view" | "comment" | undefined) ?? null,
      email: { ready: emailReady(cfg), mode: cfg.mode, left: rateLimit(sent, 0).left },
      defaultAccess: access as SendAccess,
      me: { id: user.id, name: user.name },
      people: list.map((p) => ({ id: p.id, name: p.name, email: p.email })),
    };
  });
}
export type SendContext = Extract<Awaited<ReturnType<typeof getSendContext>>, { ok: true }>["data"];

/* Send ------------------------------------------------------------------------------------------------- */

const sendInput = z.object({
  target,
  to: z.array(z.string().max(300)).min(1, "Add someone to send it to.").max(MAX_RECIPIENTS, `Send to ${MAX_RECIPIENTS} people or fewer at a time.`),
  subject: z.string().max(300).default(""),
  message: z.string().max(5000, "Keep the message under 5,000 characters.").default(""),
  access: z.enum(SEND_ACCESS),
  includeSnapshot: z.boolean().default(true),
  /** app: PBS delivers (Inbox and email); mail: the person's own mail app. */
  via: z.enum(["app", "mail"]),
});
export type SendInput = z.input<typeof sendInput>;

/** Links in emails need a trusted address; this is shown when APP_URL is unset (see src/server/app-url.ts). */
const APP_URL_MISSING = "PBS doesn't know its own web address yet, so it can't put links in emails. Ask your administrator to set APP_URL.";

export async function sendItem(input: SendInput) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = sendInput.parse(input);
    const { item, level, page } = await describe(user, v.target);
    const list = await people(user);
    const { recipients, invalid } = parseRecipients(v.to, list);
    if (invalid.length) throw new AppError("VALIDATION", `Not an email address or a person here: ${invalid.slice(0, 3).join(", ")}`);
    if (!recipients.length) throw new AppError("VALIDATION", "Add someone to send it to.");
    if (recipients.length > MAX_RECIPIENTS) throw new AppError("VALIDATION", `Send to ${MAX_RECIPIENTS} people or fewer at a time.`);
    const members = recipients.filter((r) => r.kind === "member");
    const outsiders = recipients.filter((r) => r.kind === "outsider");
    if (user.role === "guest" && outsiders.length) throw new AppError("FORBIDDEN", "Guests can send only to people in this organisation.");

    // Everything that can refuse comes before anything is granted or sent.
    const origin = await appOrigin();
    if (!origin) throw new AppError("VALIDATION", APP_URL_MISSING);
    const cfg = await emailConfig(user.workspaceId);
    const settingsOf = new Map(list.map((p) => [p.id, readSettings(p.settings)]));
    const emailMembers = v.via === "app" && emailReady(cfg) ? members.filter((m) => m.id !== user.id && settingsOf.get(m.id)?.["notifications.emailSentToYou"] !== false) : [];
    if (v.via === "app" && outsiders.length && !emailReady(cfg))
      throw new AppError("VALIDATION", "Email isn't set up, so PBS can't email outside addresses. Use “Open in my mail app”, or ask a teamspace owner to set up Settings ▸ Workspace ▸ Email.");
    const emails = v.via === "app" ? emailMembers.length + outsiders.length : 0;
    if (emails) {
      const rl = rateLimit(await sentLastHour(user.id), emails);
      if (!rl.ok) throw new AppError("CONFLICT", `You can send ${rl.left} more email${rl.left === 1 ? "" : "s"} this hour (30 an hour). Try fewer people or later.`);
    }

    // Access. Members below the level get a share; nobody is ever lowered. Outsiders share the page's public link.
    const memberUsers = members.length ? await db.select().from(users).where(inArray(users.id, members.map((m) => m.id))) : [];
    const toShare: string[] = [];
    for (const m of memberUsers) {
      const want = grantFor("member", v.access).share;
      if (!want) continue;
      const theirs = (await pageAccess(m, page.id))?.level ?? null;
      if (!atLeast(theirs, want)) toShare.push(m.id);
    }
    const wantLink = outsiders.length ? grantFor("outsider", v.access).link : null;
    let link = await liveLink(page.id);
    const linkNeeded = Boolean(wantLink && (!link || rank(link.level as Level) < rank(wantLink)));
    if ((toShare.length || linkNeeded) && level !== "full")
      throw new AppError("FORBIDDEN", "Only people with Full access can give access. Choose “Just a link”, or ask someone with Full access to share it.");
    if (toShare.length) {
      const r = await invite(page.id, { principals: toShare.map((id) => ({ kind: "user" as const, id })), level: grantFor("member", v.access).share! });
      if (!r.ok) throw new AppError("FORBIDDEN", r.error);
    }
    if (linkNeeded) {
      const r = await setGeneralAccess(page.id, { level: wantLink!, expiresOn: link?.expiresAt ? expiryDay(link.expiresAt, await workspaceTimeZone(user.workspaceId)) : null });
      if (!r.ok) throw new AppError("FORBIDDEN", r.error);
      link = await liveLink(page.id);
    }

    const memberUrl = `${origin}${item.path}`;
    const publicUrl = link ? `${origin}/s/${link.token}${item.hash}` : null;
    // Each recipient reads the default subject in their own language; one the sender wrote goes to everybody as it is.
    const locale = await localesFor(db, [user.id, ...members.map((m) => m.id)]);
    const words = perLanguage(sendWords);
    const theirs = (userId?: string) => (userId ? locale(userId).language : workspace);
    const workspace = await workspaceLanguage(db, user.workspaceId);
    const suggested = words(theirs(user.id)).subject(user.name, item);
    const typed = oneLine(v.subject) === suggested ? "" : oneLine(v.subject);
    const subjectFor = (userId?: string) => typed || words(theirs(userId)).subject(user.name, item);
    const subject = typed || suggested; // the mail-app route: the sender's own email
    const message = v.message.trim();
    const snapshot = v.includeSnapshot ? item.snapshot : null;

    // Inbox for members (not for the mail-app route: that's the person's own email).
    if (v.via !== "mail" && members.length) {
      const detail = (userId: string) => ({ subject: subjectFor(userId), message: message.slice(0, 2000), ...(item.blockId ? { blockId: item.blockId } : {}), label: words(theirs(userId)).label(item) });
      await db.insert(notifications).values(
        members.map((m) => ({ workspaceId: user.workspaceId, userId: m.id, actorId: user.id, pageId: page.id, kind: "sent_to_you" as const, sourceId: `send:${randomUUID()}`, detail: detail(m.id) })),
      );
    }

    // Email. A member reads it in their language; an outside address in the workspace's.
    const mailWords = perLanguage((language) => {
      const t = translator(language, "mail.send");
      return t;
    });
    const accessLine = (kind: "member" | "outsider") => {
      const g = grantFor(kind, v.access);
      const lv = g.share ?? g.link ?? (kind === "outsider" ? (link?.level as "view" | "comment" | undefined) : undefined);
      return lv ?? "none";
    };
    const mailOf = (to: string, kind: "member" | "outsider", userId?: string) => {
      const url = kind === "outsider" ? (publicUrl ?? memberUrl) : memberUrl;
      const t = mailWords(theirs(userId));
      const subject = subjectFor(userId);
      return { to, subject, ...renderEmail({ senderName: user.name, workspaceName: "", subject, message, itemLabel: words(theirs(userId)).label(item), url, accessLine: t("access", { level: accessLine(kind) }), snapshot }, t) };
    };
    const results = emails
      ? await deliver(cfg, [...emailMembers.map((m) => mailOf(m.email, "member", m.id)), ...outsiders.map((o) => mailOf(o.email, "outsider"))], {
          workspaceId: user.workspaceId,
          senderId: user.id,
          replyTo: { name: user.name, address: user.email },
          pageId: page.id,
          itemRef: item.itemRef,
        })
      : [];

    // The mail-app route: links with the same subject, message and link.
    let compose: { mailto: string; gmail: string } | null = null;
    if (v.via === "mail") {
      const url = outsiders.length && publicUrl ? publicUrl : memberUrl;
      const snap = snapshot?.kind === "lines" ? snapshot.lines.join("\n") : snapshot?.kind === "table" ? snapshot.rows.map(([k, x]) => `${k}: ${x}`).join("\n") : "";
      const body = [message, snap && excerpt(snap, 600).replace(/ • /g, "\n• "), `${item.title}: ${url}`].filter(Boolean).join("\n\n");
      compose = composeLinks({ to: recipients.map((r) => r.email), subject, body });
    }

    await db.insert(auditLog).values({
      workspaceId: user.workspaceId,
      actorId: user.id,
      pageId: page.id,
      action: `send.${v.via}`,
      detail: { item: item.itemRef, access: v.access, members: members.map((m) => m.id), outsiders: outsiders.length, emails: results.map((r) => ({ to: r.to, status: r.status })) },
    });
    return {
      members: members.length,
      outsiders: outsiders.length,
      shared: toShare.length,
      emails: results.map((r) => ({ to: r.to, status: r.status, error: r.error })),
      publicUrl,
      memberUrl,
      compose,
    };
  });
}

/* Settings ▸ Workspace ▸ Email ----------------------------------------------------------------------- */

export async function getEmailSettings() {
  const user = await getCurrentUser();
  const cfg = await emailConfig(user.workspaceId);
  const s = cfg.smtp;
  return {
    canManage: canManageOrg(user.role),
    mode: cfg.mode,
    smtp: { host: s?.host ?? "", port: s?.port ?? 587, secure: s?.secure ?? false, user: s?.user ?? "", fromName: s?.fromName ?? "PBS", fromAddress: s?.fromAddress ?? "", passwordSaved: Boolean(s?.pass) },
    appSecretSet: (process.env.APP_SECRET ?? "").length >= 32,
    myEmail: user.email,
  };
}
export type EmailSettings = Awaited<ReturnType<typeof getEmailSettings>>;

const emailForm = z.object({
  mode: z.enum(["off", "smtp", "log"]),
  smtp: z.object({
    host: z.string().trim().max(253),
    port: z.coerce.number({ error: "Port must be 1 to 65535." }).int("Port must be a whole number.").min(1, "Port must be 1 to 65535.").max(65535, "Port must be 1 to 65535."),
    secure: z.boolean(),
    user: z.string().trim().max(254),
    fromName: z.string().trim().max(100),
    fromAddress: z.string().trim().max(254),
    /** New password; empty keeps the saved one. */
    password: z.string().max(1000).default(""),
    clearPassword: z.boolean().default(false),
  }),
});

export async function saveEmailSettings(input: z.input<typeof emailForm>) {
  return run(async () => {
    const user = await getCurrentUser();
    if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only organisation owners and admins can change email delivery.");
    const v = emailForm.parse(input);
    const prev = await emailConfig(user.workspaceId);
    if (v.mode === "smtp") {
      const refused = await smtpSaveError(v.smtp.host, v.smtp.port);
      if (refused) throw new AppError("VALIDATION", refused);
      if (!/^[A-Za-z0-9.:-]+$/.test(v.smtp.host)) throw new AppError("VALIDATION", "Enter the SMTP server's host name, e.g. smtp.example.com.");
      if (!isEmail(v.smtp.fromAddress)) throw new AppError("VALIDATION", "Enter the From address, e.g. pbs@example.com.");
    }
    if (v.smtp.password && (process.env.APP_SECRET ?? "").length < 32) throw new AppError("VALIDATION", "Set APP_SECRET in .env first (openssl rand -hex 32): the password is encrypted with it.");
    const pass = v.smtp.clearPassword ? undefined : v.smtp.password ? seal(v.smtp.password) : prev.smtp?.pass;
    const next: EmailConfig = emailConfigSchema.parse({
      mode: v.mode,
      smtp: { host: v.smtp.host, port: v.smtp.port, secure: v.smtp.secure, user: v.smtp.user, fromName: oneLine(v.smtp.fromName, 100), fromAddress: v.smtp.fromAddress, ...(pass ? { pass } : {}) },
    });
    const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
    await db.update(workspaces).set({ settings: { ...(ws?.settings ?? {}), email: next } }).where(eq(workspaces.id, user.workspaceId));
    await db.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "email.settings", detail: { mode: next.mode, host: next.smtp?.host ?? null, passwordChanged: Boolean(v.smtp.password) || v.smtp.clearPassword } });
    return null;
  });
}

/** A test email to me through the saved setup. */
export async function sendTestEmail() {
  return run(async () => {
    const user = await getCurrentUser();
    if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only organisation owners and admins can send a test email.");
    const cfg = await emailConfig(user.workspaceId);
    if (!emailReady(cfg)) throw new AppError("VALIDATION", "Save a delivery setup first.");
    if (!rateLimit(await sentLastHour(user.id), 1).ok) throw new AppError("CONFLICT", "You've sent 30 emails this hour. Try again later.");
    const origin = await appOrigin();
    if (!origin) throw new AppError("VALIDATION", APP_URL_MISSING);
    const subject = "PBS test email";
    const body = renderEmail({ senderName: user.name, workspaceName: "", subject, message: "If you can read this, PBS can send email.", itemLabel: "a test email", url: `${origin}/settings/organisation/email`, accessLine: "Settings ▸ Organisation ▸ Email.", snapshot: null });
    const [r] = await deliver(cfg, [{ to: user.email, subject, ...body }], { workspaceId: user.workspaceId, senderId: user.id, itemRef: "test" });
    if (r.status === "failed") throw new AppError("CONFLICT", `The test email failed: ${r.error}`);
    return { to: user.email, status: r.status };
  });
}

/** Settings ▸ Organisation ▸ Email outbox: the latest emails, everyone's for owners and admins, otherwise mine. */
export async function listOutbox() {
  const user = await getCurrentUser();
  const all = canManageOrg(user.role);
  return db
    .select({ id: outbox.id, to: outbox.to, subject: outbox.subject, status: outbox.status, error: outbox.error, itemRef: outbox.itemRef, pageId: outbox.pageId, createdAt: outbox.createdAt, sentAt: outbox.sentAt, sender: users.name, html: outbox.html })
    .from(outbox)
    .leftJoin(users, eq(users.id, outbox.senderId))
    .where(and(eq(outbox.workspaceId, user.workspaceId), all ? undefined : eq(outbox.senderId, user.id)))
    .orderBy(desc(outbox.createdAt))
    .limit(50);
}

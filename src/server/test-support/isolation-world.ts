/*
 * 7.8 GP-1: a whole organisation with one of everything that has an id, the rows it owns (for before/after comparison, scoped by
 * the export manifest) and their removal. Three are made: A attacks, B is attacked, C runs the same calls with its own ids.
 */
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sql, type SQL } from "drizzle-orm";
import * as Y from "yjs";
import type { db as Db } from "../db";
import { generateToken, MCP_TOKEN_PREFIX } from "@/lib/api/token";
import { hashToken } from "@/lib/auth";
import * as s from "../db/schema";
import { MANIFEST, purgeOrder, scopeWhere } from "../general/manifest";
import { seal } from "../secret-box";

export type Code = "A" | "B" | "C";
/** Every string in an organisation's data carries this, so a leak is visible in any output. */
export const marker = (code: Code) => `ZZQ${code}`;
export type Ids = Record<string, string>;

/** A page body with a paragraph and one comment thread, as the editor stores it. */
/** Each organisation's comment thread id (comments live inside the page document, not in a table). */
const threadId = (code: Code) => `11111111-2222-4333-8444-55555555555${code === "A" ? 1 : code === "B" ? 2 : 3}`;
function body(text: string, userId: string, thread_: string): Uint8Array {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  doc.getXmlFragment("document-store").insert(0, [group]);
  const c = new Y.XmlElement("blockContainer");
  c.setAttribute("id", "blk1");
  const p = new Y.XmlElement("paragraph");
  const t = new Y.XmlText();
  p.insert(0, [t]);
  c.insert(0, [p]);
  group.insert(0, [c]);
  t.insert(0, text);
  const thread = new Y.Map<unknown>();
  const comment = new Y.Map<unknown>();
  comment.set("id", "c1");
  comment.set("userId", userId);
  comment.set("createdAt", Date.now());
  comment.set("body", [{ type: "paragraph", content: text }]);
  comment.set("reactionsByUser", new Y.Map());
  const comments = new Y.Array<Y.Map<unknown>>();
  comments.push([comment]);
  thread.set("type", "thread");
  thread.set("id", thread_);
  thread.set("comments", comments);
  thread.set("createdAt", Date.now());
  thread.set("updatedAt", Date.now());
  thread.set("resolved", false);
  doc.getMap("threads").set(thread_, thread);
  return Y.encodeStateAsUpdate(doc);
}

export async function seedWorld(db: typeof Db, code: Code, dualEmail: string, uploadDir: string, made: string[] = []) {
  const M = marker(code);
  const n = `ZZ ${M}`;
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const one = async <T>(q: Promise<T[]>) => (await q)[0];
  const o: Ids = {};
  const W = await one(db.insert(s.workspaces).values({ name: `${n} org`, settings: { email: { mode: "log" } } }).returning());
  o.ws = W.id;
  made.push(W.id); // purged even if the seeding stops half way
  const person = (label: string, role: "owner" | "admin" | "member" | "guest", email = `zz-${code}-${label}-${tag}@example.com`) =>
    one(db.insert(s.users).values({ workspaceId: W.id, email, name: `${n} ${label}`, role }).returning());
  // A and B share one email (the person in both organisations); A also has `solo`, who is only in A. B's and C's owners are whoever runs them.
  const owner = await person("owner", "owner", code === "C" ? undefined : dualEmail);
  const solo = await person("solo", "owner");
  const member = await person("member", "member");
  const guest = await person("guest", "guest");
  Object.assign(o, { owner: owner.id, solo: solo.id, member: member.id, guest: guest.id });
  const emails = { owner: owner.email, solo: solo.email, member: member.email, guest: guest.email };
  o.memberEmail = member.email;

  const role = await one(db.insert(s.orgRoles).values({ workspaceId: W.id, name: `${n} role`, capabilities: [] }).returning());
  const company = await one(db.insert(s.clientCompanies).values({ workspaceId: W.id, name: `${n} company`, createdBy: owner.id }).returning());
  await db.update(s.users).set({ clientCompanyId: company.id }).where(sql`id = ${guest.id}`);
  const team = await one(db.insert(s.teams).values({ workspaceId: W.id, name: `${n} team`, leadUserId: owner.id }).returning());
  await db.insert(s.teamMembers).values({ teamId: team.id, userId: member.id });
  Object.assign(o, { role: role.id, company: company.id, team: team.id });

  const ts = await one(db.insert(s.teamspaces).values({ workspaceId: W.id, name: `${n} space`, description: `${n} about`, createdBy: owner.id, visibility: "open" }).returning());
  const tsClosed = await one(db.insert(s.teamspaces).values({ workspaceId: W.id, name: `${n} closed`, createdBy: owner.id, visibility: "closed" }).returning());
  await db.insert(s.teamspaceMembers).values([
    { teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" },
    { teamspaceId: ts.id, userId: solo.id, role: "owner", sidebarPosition: "a0" },
    { teamspaceId: ts.id, userId: member.id, role: "member", sidebarPosition: "a0" },
    { teamspaceId: tsClosed.id, userId: owner.id, role: "owner", sidebarPosition: "a1" },
    { teamspaceId: tsClosed.id, userId: solo.id, role: "owner", sidebarPosition: "a1" },
  ]);
  const resource = await one(db.insert(s.teamspaceResources).values({ teamspaceId: ts.id, title: `${n} link`, url: "https://example.com/r", position: "a0", createdBy: owner.id }).returning());
  const joinRequest = await one(db.insert(s.teamspaceJoinRequests).values({ teamspaceId: tsClosed.id, userId: member.id, message: `${n} join` }).returning());
  Object.assign(o, { ts: ts.id, tsClosed: tsClosed.id, resource: resource.id, joinRequest: joinRequest.id });

  let pos = 0;
  const page = (label: string, v: Partial<typeof s.pages.$inferInsert> = {}) =>
    one(db.insert(s.pages).values({ workspaceId: W.id, teamspaceId: ts.id, title: `${n} ${label}`, position: `a${"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"[pos++]}`, createdBy: owner.id, lastEditedBy: owner.id, lastEditedAt: new Date(), ...v }).returning());
  const doc = (pageId: string, label: string) => db.insert(s.pageDocs).values({ pageId, state: Buffer.from(body(`${n} ${label} body`, owner.id, threadId(code))) as never });

  const pg = await page("page");
  const child = await page("child", { parentId: pg.id });
  const trash = await page("trashed", { deletedAt: new Date(), deletedBy: owner.id });
  await db.update(s.pages).set({ trashRootId: trash.id }).where(sql`id = ${trash.id}`);
  const myPage = await page("my page", { teamspaceId: null, ownerId: owner.id });
  await doc(pg.id, "page");
  await doc(child.id, "child");
  Object.assign(o, { page: pg.id, child: child.id, trash: trash.id, myPage: myPage.id });

  const dbp = await page("table", { kind: "database" });
  const db2 = await page("other table", { kind: "database" });
  const prop = (databasePageId: string, name: string, type: string, p: string, extra: Partial<typeof s.databaseProps.$inferInsert> = {}) =>
    one(db.insert(s.databaseProps).values({ databasePageId, name: `${n} ${name}`, type: type as never, position: p, ...extra }).returning());
  const pTitle = await prop(dbp.id, "Name", "title", "a0");
  const pText = await prop(dbp.id, "Text", "text", "a1");
  const pSelect = await prop(dbp.id, "Pick", "select", "a2", { options: [{ id: `opt-${M}`, name: `${n} option`, color: "blue" }] });
  const pDate = await prop(dbp.id, "Due", "date", "a3");
  const pPerson = await prop(dbp.id, "Who", "person", "a4");
  const pFiles = await prop(dbp.id, "Files", "files", "a5");
  const pRelation = await prop(dbp.id, "Linked", "relation", "a6", { config: { relation: { databaseId: db2.id } } });
  const pFormula = await prop(dbp.id, "Calc", "formula", "a7", { config: { formula: { text: "1+1" } } });
  const pRollup = await prop(dbp.id, "Sum", "rollup", "a8", { config: { rollup: { relationPropId: pRelation.id, targetPropId: "title", fn: "show_original" } } });
  const p2Title = await prop(db2.id, "Name", "title", "a0");
  const pLinks = await prop(dbp.id, "Objects", "relation", "a9", { config: { links: { kinds: ["page", "person", "teamspace"] } } });
  Object.assign(o, { db: dbp.id, db2: db2.id, pTitle: pTitle.id, pText: pText.id, pSelect: pSelect.id, pDate: pDate.id, pPerson: pPerson.id, pFiles: pFiles.id, pRelation: pRelation.id, pFormula: pFormula.id, pRollup: pRollup.id, p2Title: p2Title.id, pLinks: pLinks.id });
  o.option = `opt-${M}`;
  const row3 = await page("target row", { parentId: db2.id, rowNumber: 1, props: {} });
  const row = await page("row", { parentId: dbp.id, rowNumber: 1, props: { [pText.id]: `${n} cell`, [pDate.id]: "2026-12-20", [pSelect.id]: `opt-${M}`, [pPerson.id]: [member.id] } });
  const row2 = await page("row two", { parentId: dbp.id, rowNumber: 2, props: {} });
  await doc(row.id, "row");
  await db.insert(s.rowLinks).values({ propId: pRelation.id, fromRowId: row.id, toRowId: row3.id, position: "a0", createdBy: owner.id });
  Object.assign(o, { row: row.id, row2: row2.id, row3: row3.id });
  const view2 = await one(db.insert(s.databaseViews).values({ databasePageId: dbp.id, name: `${n} view two`, position: "a3", createdBy: owner.id }).returning());
  o.view2 = view2.id;
  const view = await one(db.insert(s.databaseViews).values({ databasePageId: dbp.id, name: `${n} view`, position: "a0", createdBy: owner.id }).returning());
  const pview = await one(db.insert(s.databaseViews).values({ databasePageId: dbp.id, name: `${n} personal`, ownerId: owner.id, position: "a1", createdBy: owner.id }).returning());
  const lview = await one(db.insert(s.databaseViews).values({ databasePageId: dbp.id, hostPageId: pg.id, hostBlockId: "blk1", name: `${n} linked`, position: "a2", createdBy: owner.id }).returning());
  // A second view in the linked block, so deleting one is allowed whichever cases ran before it (the parts of a run differ).
  await db.insert(s.databaseViews).values({ databasePageId: dbp.id, hostPageId: pg.id, hostBlockId: "blk1", name: `${n} linked two`, position: "a4", createdBy: owner.id });
  Object.assign(o, { view: view.id, pview: pview.id, lview: lview.id });

  const dash = await page("dashboard", { kind: "dashboard", props: { widgets: [{ id: `wid-${M}`, kind: "view", span: 1, title: `${n} widget`, viewId: view.id, databaseId: dbp.id }] } });
  const synced = await page("synced", { kind: "synced" });
  Object.assign(o, { dash: dash.id, synced: synced.id, widget: `wid-${M}` });
  o.block = "blk1";
  o.thread = threadId(code);

  const file = async (label: string, pageId: string | null, mime = "text/plain") => {
    const key = `${W.id}/${randomUUID()}`;
    const bytes = mime === "image/png" ? Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex") : Buffer.from(`${n} ${label} bytes`);
    mkdirSync(dirname(join(uploadDir, key)), { recursive: true });
    writeFileSync(join(uploadDir, key), bytes);
    return one(db.insert(s.files).values({ workspaceId: W.id, pageId, name: `${n} ${label}.${mime === "image/png" ? "png" : "txt"}`, mime, size: bytes.length, storageKey: key, createdBy: owner.id }).returning());
  };
  const f = await file("file", pg.id);
  const image = await file("image", pg.id, "image/png");
  const image2 = await file("image two", pg.id, "image/png");
  o.file = f.id;
  o.image = image.id;
  o.image2 = image2.id;
  o.fileUrl = `/api/files/${image.id}`;
  o.fileUrl2 = `/api/files/${image2.id}`;

  const teamShare = await one(db.insert(s.pageShares).values({ pageId: pg.id, userId: member.id, level: "edit", createdBy: owner.id }).returning());
  const guestShare = await one(db.insert(s.pageShares).values({ pageId: pg.id, userId: guest.id, level: "view", createdBy: owner.id, clientActions: ["comment"] }).returning());
  const linkToken = `zzlink${code}${tag}`.padEnd(24, "x");
  const link = await one(db.insert(s.shareLinks).values({ token: linkToken, pageId: pg.id, level: "comment", createdBy: owner.id }).returning());
  await db.insert(s.shareLinkRedemptions).values({ linkId: link.id, userId: member.id });
  const request = await one(db.insert(s.pageAccessRequests).values({ pageId: myPage.id, userId: member.id, message: `${n} please` }).returning());
  const viewShare = await one(db.insert(s.viewShares).values({ workspaceId: W.id, viewId: view.id, userId: guest.id, createdBy: owner.id }).returning());
  await db.insert(s.clientViewScopes).values({ viewShareId: viewShare.id, fieldIds: [pTitle.id, pText.id], allowRowPeek: true, allowExport: true, createdBy: owner.id });
  Object.assign(o, { share: teamShare.id, guestShare: guestShare.id, link: link.id, linkToken, accessRequest: request.id, viewShare: viewShare.id });

  const rowTemplate = await one(db.insert(s.rowTemplates).values({ databasePageId: dbp.id, name: `${n} row template`, defaults: { [pText.id]: `${n} default` }, position: "a0", createdBy: owner.id }).returning());
  const formToken = `zzform${code}${tag}`.padEnd(32, "x");
  const form = await one(db.insert(s.databaseForms).values({ databasePageId: dbp.id, token: formToken, title: `${n} form`, name: `${n} form`, fields: [{ propId: pTitle.id, label: `${n} q`, required: false }, { propId: pRelation.id, label: "Linked", required: false }, { propId: pPerson.id, label: "Who", required: false }], createdBy: owner.id }).returning());
  const dbTemplate = await one(db.insert(s.dbTemplates).values({ workspaceId: W.id, name: `${n} table template`, definition: { props: [{ key: "t", name: "Name", type: "title" }], views: [], rows: [] } as never, createdBy: owner.id }).returning());
  const pageTemplate = await one(db.insert(s.pageTemplates).values({ workspaceId: W.id, name: `${n} page template`, content: [{ id: randomUUID(), parentId: null, title: `${n} templated`, iconEmoji: null, coverUrl: null, coverPosition: 50, options: {}, state: null }] as never, createdBy: owner.id }).returning());
  const component = await one(db.insert(s.savedComponents).values({ workspaceId: W.id, name: `${n} component`, blocks: [{ type: "paragraph", content: `${n} component text` }], createdBy: owner.id }).returning());
  const pageVersion = await one(db.insert(s.pageVersions).values({ pageId: pg.id, state: Buffer.from(body(`${n} old body`, owner.id, threadId(code))) as never, editorIds: [owner.id] }).returning());
  const tableVersion = await one(db.insert(s.tableVersions).values({ databasePageId: dbp.id, snapshot: { props: [], views: [], rows: [] }, label: `${n} version`, createdBy: owner.id }).returning());
  const recurrence = await one(db.insert(s.recurrences).values({ workspaceId: W.id, databasePageId: dbp.id, rowId: row.id, ownerId: owner.id, schedule: { rule: { freq: "week", interval: 1 }, start: "2027-01-04", datePropId: pDate.id, leadDays: 0 }, nextDate: "2027-01-04" }).returning());
  const option = await one(db.insert(s.workspaceOptions).values({ workspaceId: W.id, kind: "select", name: `${n} shared option`, color: "blue", createdBy: owner.id }).returning());
  Object.assign(o, { rowTemplate: rowTemplate.id, form: form.id, formToken, dbTemplate: dbTemplate.id, pageTemplate: pageTemplate.id, component: component.id, pageVersion: pageVersion.id, tableVersion: tableVersion.id, recurrence: recurrence.id, wsOption: option.id });

  // "skipped": no alert sweep (this server's or another test's) picks these up.
  const notification = await one(db.insert(s.notifications).values({ deliveryState: "skipped", workspaceId: W.id, userId: owner.id, actorId: member.id, pageId: pg.id, kind: "review", sourceId: `rev-${M}`, detail: { message: `${n} review` }, reviewState: "open" }).returning());
  await db.insert(s.notifications).values([
    { deliveryState: "skipped", workspaceId: W.id, userId: solo.id, actorId: member.id, pageId: pg.id, kind: "mention", sourceId: `men-${M}`, detail: { message: `${n} mention` } },
    { deliveryState: "skipped", workspaceId: W.id, userId: owner.id, actorId: member.id, pageId: pg.id, kind: "show", sourceId: `show-${M}`, detail: { message: `${n} shown` } },
  ]);
  await db.insert(s.favorites).values({ userId: owner.id, pageId: pg.id, position: "a0" });
  await db.insert(s.follows).values({ workspaceId: W.id, userId: owner.id, pageId: pg.id, mode: "following", reason: "manual" });
  await db.insert(s.reminders).values({ workspaceId: W.id, userId: owner.id, pageId: row.id, sourceId: `prop:${pDate.id}`, remindAt: new Date(Date.now() + 86_400_000), offsetMinutes: 0 });
  const audit = await one(db.insert(s.auditLog).values({ workspaceId: W.id, actorId: owner.id, pageId: pg.id, action: "share.add", actorLabel: `${n} owner`, targetLabel: `${n} page` }).returning());
  const outbox = await one(db.insert(s.outbox).values({ workspaceId: W.id, senderId: owner.id, to: member.email, subject: `${n} subject`, html: `${n} html`, text: `${n} text`, status: "logged", pageId: pg.id }).returning());
  Object.assign(o, { notification: notification.id, audit: audit.id, outbox: outbox.id });

  const asset = await one(db.insert(s.proofAssets).values({ workspaceId: W.id, pageId: pg.id, title: `${n} proof`, createdBy: owner.id }).returning());
  const version = await one(db.insert(s.proofVersions).values({ assetId: asset.id, number: 1, fileId: image.id, createdBy: owner.id }).returning());
  const pin = await one(db.insert(s.proofPins).values({ versionId: version.id, number: 1, x: 100, y: 100, createdBy: owner.id }).returning());
  await db.insert(s.proofComments).values({ pinId: pin.id, body: `${n} pin comment`, createdBy: owner.id });
  Object.assign(o, { asset: asset.id, proofVersion: version.id, pin: pin.id });

  /* Meetings */
  const taskTarget = await one(db.insert(s.meetingTaskTargets).values({ workspaceId: W.id, name: `${n} target`, tableId: dbp.id, fieldMap: { title: pTitle.id } as never, createdBy: owner.id }).returning());
  const template = await one(db.insert(s.meetingTemplates).values({ workspaceId: W.id, name: `${n} notes`, sections: [{ id: "s1", title: `${n} section`, kind: "text" }] as never, position: "a0", createdBy: owner.id, updatedBy: owner.id }).returning());
  const mp = await page("meeting", { kind: "meeting", teamspaceId: ts.id });
  await doc(mp.id, "meeting notes");
  const share = await one(db.insert(s.pageShares).values({ pageId: mp.id, userId: member.id, level: "view", createdBy: owner.id }).returning());
  await db.insert(s.meetings).values({ id: mp.id, workspaceId: W.id, mode: "online", language: "en", status: "ready", ownerUserId: owner.id, teamspaceId: ts.id, contextType: "teamspace", contextId: ts.id, contextAccess: "follow", heldAt: new Date(), agenda: `${n} agenda` });
  const attendee = await one(db.insert(s.meetingAttendees).values({ meetingId: mp.id, userId: member.id, displayName: `${n} attendee`, email: member.email, addedBy: owner.id }).returning());
  await db.insert(s.meetingAttendees).values({ meetingId: mp.id, userId: owner.id, displayName: `${n} host`, role: "host", addedBy: owner.id });
  await db.insert(s.meetingNotes).values({ meetingId: mp.id, userId: owner.id, content: [{ type: "paragraph", content: `${n} my note` }], plainText: `${n} my note` });
  const recording = await one(db.insert(s.recordings).values({ meetingId: mp.id, kind: "live_mic", channels: ["mic"], status: "open" }).returning());
  await db.insert(s.recordingChunks).values({ recordingId: recording.id, channel: "mic", seq: 0, startMs: 0, durationMs: 1000, mime: "audio/webm", sizeBytes: 3, sha256: "x", storageKey: f.storageKey! });
  const transcript = await one(db.insert(s.transcripts).values({ meetingId: mp.id, provider: "fake", language: "en", status: "ready" }).returning());
  const segment = await one(db.insert(s.transcriptSegments).values({ transcriptId: transcript.id, recordingId: recording.id, channel: "mic", speakerLabel: "mic_1", startMs: 0, endMs: 900, text: `${n} spoken words` }).returning());
  const summary = await one(db.insert(s.meetingSummaries).values({ meetingId: mp.id, versionNo: 1, isCurrent: true, status: "ready", trigger: "manual", model: "fake", promptVersion: "x", language: "en", overview: `${n} overview`, inputHash: "h" }).returning());
  const item = await one(db.insert(s.meetingActionItems).values({ meetingId: mp.id, summaryId: summary.id, source: "person", text: `${n} action`, position: "a0", createdBy: owner.id }).returning());
  const suggestion = await one(db.insert(s.meetingActionItems).values({ meetingId: mp.id, source: "ai", text: `${n} suggested`, position: "a1", status: "suggested", reviewStatus: "suggested", suggestedTo: owner.id, suggestedTeamspaceId: ts.id, teamspaceId: ts.id, createdBy: owner.id }).returning());
  const scope = await one(db.insert(s.meetingShareScopes).values({ meetingId: mp.id, shareId: share.id, includeNotes: true, includeTranscript: true, createdBy: owner.id }).returning());
  await db.insert(s.teamspaceTaskTables).values({ teamspaceId: ts.id, tableId: dbp.id, fieldMap: { title: pTitle.id } as never, setBy: owner.id });
  Object.assign(o, { taskTarget: taskTarget.id, meetingTemplate: template.id, meeting: mp.id, meetingShare: share.id, attendee: attendee.id, recording: recording.id, transcript: transcript.id, segment: segment.id, summary: summary.id, item: item.id, suggestion: suggestion.id, scope: scope.id });

  /* Google, Drive, calendar */
  const conn = async (userId: string, email: string) =>
    one(db.insert(s.userConnections).values({ workspaceId: W.id, userId, provider: "google", accountEmail: email, scopes: ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/calendar"], accessSealed: seal(`tok-${code}`), refreshSealed: seal(`ref-${code}`), expiresAt: new Date(Date.now() + 86_400_000) }).returning());
  const connection = await conn(owner.id, owner.email);
  await conn(solo.id, solo.email);
  o.connection = connection.id;
  o.driveFile = `file${code}0001`;
  o.driveFolder = `folder${code}001`;
  const dl = await one(db.insert(s.driveFileLinks).values({ workspaceId: W.id, driveFileId: o.driveFile, kind: "file", name: `${n} drive doc`, mimeType: "text/plain", previewKind: "other", webViewLink: "https://drive.google.com/x", firstLinkedBy: owner.id }).returning());
  const dlf = await one(db.insert(s.driveFileLinks).values({ workspaceId: W.id, driveFileId: o.driveFolder, kind: "folder", name: `${n} drive folder`, mimeType: "application/vnd.google-apps.folder", previewKind: "folder", webViewLink: "https://drive.google.com/y", firstLinkedBy: owner.id }).returning());
  await db.insert(s.driveLinkPages).values([{ linkId: dl.id, pageId: pg.id, workspaceId: W.id }, { linkId: dlf.id, pageId: pg.id, workspaceId: W.id }]);
  const mapping = await one(db.insert(s.driveFolderMappings).values({ workspaceId: W.id, scopeType: "teamspace", teamspaceId: ts.id, driveFolderId: o.driveFolder, folderName: `${n} folder`, folderPath: `${n}/folder`, setBy: owner.id }).returning());
  const move = await one(db.insert(s.fileMoves).values({ workspaceId: W.id, fileId: f.id, direction: "to_drive", status: "failed", targetFolderId: o.driveFolder, targetFolderName: `${n} folder`, bytesTotal: 10, requestedBy: owner.id }).returning());
  const driveRequest = await one(db.insert(s.driveAccessRequests).values({ linkId: dl.id, requesterUserId: member.id, notifiedUserId: owner.id, pageId: pg.id, message: `${n} drive please` }).returning());
  await db.insert(s.googleCreatedFiles).values({ workspaceId: W.id, linkId: dl.id, kind: "doc", name: `${n} created`, parentFolderId: o.driveFolder, parentFolderName: `${n} folder`, pageId: pg.id, createdBy: owner.id });
  Object.assign(o, { driveLink: dl.id, folderLink: dlf.id, mapping: mapping.id, move: move.id, driveRequest: driveRequest.id });

  const gcal = async (userId: string, connectionId: string) =>
    one(db.insert(s.googleCalendars).values({ workspaceId: W.id, userId, connectionId, googleId: `cal-${M}-${userId.slice(0, 8)}@example.com`, name: `${n} calendar`, accessRole: "owner", isPrimary: true, isShown: true }).returning());
  const calendar = await gcal(owner.id, connection.id);
  o.calendar = calendar.id;
  o.event = `event${code.toLowerCase()}0001`;
  await db.insert(s.calendarEvents).values({ workspaceId: W.id, calendarId: calendar.id, googleEventId: o.event, title: `${n} event`, startsAt: new Date("2026-12-23T10:00:00Z"), endsAt: new Date("2026-12-23T11:00:00Z"), timeZone: "Asia/Kolkata", htmlLink: "https://calendar.google.com/e", etag: "1", googleUpdatedAt: new Date(), canEdit: true });
  const push = await one(db.insert(s.calendarPushCalendars).values({ workspaceId: W.id, name: `${n} push`, googleId: `push-${M}@example.com`, ownerConnectionId: connection.id, createdBy: owner.id }).returning());
  const source = await one(db.insert(s.calendarSources).values({ workspaceId: W.id, tableId: dbp.id, dateFieldId: pDate.id, name: `${n} source`, pushEnabled: true, pushCalendarId: push.id, createdBy: owner.id, updatedBy: owner.id }).returning());
  const pushItem = await one(db.insert(s.calendarPushItems).values({ sourceId: source.id, rowId: row.id, pushCalendarId: push.id, googleEventId: `g${M.toLowerCase()}`, status: "error", lastError: `${n} failed` }).returning());
  await db.insert(s.calendarPrefs).values({ workspaceId: W.id, userId: owner.id, taskSourceId: source.id, hiddenSourceIds: [] });
  Object.assign(o, { pushCalendar: push.id, source: source.id, pushItem: pushItem.id });

  /* Search, notifications, API, 7.8 */
  const hash = (v: string) => createHash("sha256").update(v).digest("hex");
  const secret = generateToken();
  o.apiSecret = secret.token;
  const apiToken = await one(db.insert(s.apiTokens).values({ workspaceId: W.id, name: `${n} token`, tokenPrefix: secret.prefix8, tokenHash: secret.hash, mode: "write", ownerId: owner.id, createdBy: owner.id, rateLimitPerMin: 600 }).returning());
  await db.insert(s.apiTokenScopes).values({ tokenId: apiToken.id, scopeType: "teamspace", teamspaceId: ts.id });
  await db.insert(s.apiTokenScopes).values({ tokenId: apiToken.id, scopeType: "table", tableId: dbp.id });
  await db.insert(s.apiCallLog).values({ workspaceId: W.id, source: "api", tokenId: apiToken.id, userId: member.id, method: "GET", path: `/${n}/path`, statusCode: 200 });
  const push1 = await one(db.insert(s.pushSubscriptions).values({ workspaceId: W.id, userId: owner.id, endpoint: `https://push.example.com/${tag}${code}`, p256dh: "x", authSealed: seal("x"), deviceLabel: `${n} phone` }).returning());
  const client = await one(db.insert(s.mcpOauthClients).values({ clientId: `mcpc_zz${code}${tag}`, clientName: `${n} client`, redirectUris: ["https://claude.example/cb"] }).returning());
  const mcp = generateToken(MCP_TOKEN_PREFIX);
  o.mcpSecret = mcp.token;
  const grant = await one(db.insert(s.mcpGrants).values({ workspaceId: W.id, userId: owner.id, clientId: client.clientId, scopes: ["read", "write"], status: "active", label: `${n} grant`, accessHash: mcp.hash, accessExpiresAt: new Date(Date.now() + 3_600_000) }).returning());
  const invitee = await person("invitee", "member", `zz-invite-${code.toLowerCase()}-${tag}@example.com`);
  const invitation = await one(db.insert(s.invitations).values({ workspaceId: W.id, email: invitee.email, userId: invitee.id, name: `${n} invitee`, role: "member", tokenHash: hashToken((o.invitationToken = `zzinvite${code}${tag}`.padEnd(43, "x"))), invitedBy: owner.id, expiresAt: new Date(Date.now() + 86_400_000) }).returning());
  await db.insert(s.invitationTeamspaces).values({ invitationId: invitation.id, teamspaceId: ts.id, role: "member" });
  await db.insert(s.onboardingState).values({ userId: owner.id, welcomeStatus: "pending" });
  const exportJob = await one(db.insert(s.workspaceExports).values({ workspaceId: W.id, requestedBy: owner.id, status: "ready", fileName: "zz", tokenHash: hash(`e-${tag}-${code}`), expiresAt: new Date(Date.now() + 3_600_000) }).returning());
  o.clientId = client.clientId;
  Object.assign(o, { apiToken: apiToken.id, pushSub: push1.id, client: client.id, grant: grant.id, invitation: invitation.id, export: exportJob.id });
  await db.insert(s.platformSettings).values({ workspaceId: W.id, apiEnabled: true, mcpEnabled: true, mcpAllowWrite: true });

  // 7.9 AU-5, AU-9. The connection has no saved secret, so nothing here can call an outside service.
  const slackConn = await one(db.insert(s.connections).values({ workspaceId: W.id, connectorKey: "slack", name: `${n} slack`, createdBy: owner.id, externalId: `T${code}${tag}` }).returning());
  await db.insert(s.connectorEvents).values({ workspaceId: W.id, connectionId: slackConn.id, direction: "out", status: "ok", summary: `${n} line` });
  const hookOut = await one(db.insert(s.webhookEndpoints).values({ workspaceId: W.id, direction: "out", name: `${n} out`, url: `https://hooks.example.com/${n}`, tableIds: [dbp.id], events: ["row.updated"], sealedSecret: seal(`whsec-${code}`), createdBy: owner.id }).returning());
  await db.insert(s.webhookDeliveries).values({ workspaceId: W.id, endpointId: hookOut.id, eventId: randomUUID(), event: "row.updated", payload: { id: `${n} payload` }, status: "ok", error: `${n} error` });
  o.webhookToken = `zzhook${code}${tag}`.padEnd(43, "x");
  const hookIn = await one(db.insert(s.webhookEndpoints).values({ workspaceId: W.id, direction: "in", name: `${n} in`, targetTableId: dbp.id, fieldMap: { note: pText.id }, tokenHash: hash(o.webhookToken), sealedSecret: seal(`whsec-in-${code}`), createdBy: owner.id }).returning());
  await db.insert(s.connectorEvents).values({ workspaceId: W.id, endpointId: hookIn.id, direction: "in", status: "ok", summary: `${n} in line` });
  const alertRule = await one(db.insert(s.alertRules).values({ workspaceId: W.id, tableId: dbp.id, name: `${n} rule`, scope: "table", triggerKind: "field_changed_to", triggerConfig: { propId: pText.id, value: "x" }, recipients: { personProps: [], roles: [], userIds: [owner.id], rowClient: false }, channels: ["inbox"], createdBy: owner.id }).returning());
  await db.insert(s.alertRuleFires).values({ workspaceId: W.id, ruleId: alertRule.id, rowId: row.id, rowTitle: `${n} alerted row`, fireKey: `k-${code}`, deliveredAt: new Date() });
  o.alertRule = alertRule.id;
  // 7.9 AU-13: a published workflow with a run waiting for the owner's approval, and a run that failed.
  const graph = { nodes: [{ id: "t", type: "trigger", config: { kind: "field_changed_to", tableId: dbp.id, propId: pText.id, value: "x" }, position: { x: 0, y: 0 } }, { id: "a", type: "approval", config: { assignee: { kind: "user", userId: owner.id }, title: `${n} approval`, taskTableId: dbp.id }, position: { x: 0, y: 100 } }], edges: [{ from: "t", to: "a" }] };
  const workflow = await one(db.insert(s.workflows).values({ workspaceId: W.id, name: `${n} flow`, status: "active", draft: graph, triggerKind: "field_changed_to", triggerTableId: dbp.id, triggerConfig: graph.nodes[0].config, createdBy: owner.id }).returning());
  const flowVersion = await one(db.insert(s.workflowVersions).values({ workspaceId: W.id, workflowId: workflow.id, number: 1, graph, publishedBy: owner.id }).returning());
  await db.update(s.workflows).set({ publishedVersionId: flowVersion.id }).where(sql`id = ${workflow.id}`);
  const flowRun = await one(db.insert(s.workflowRuns).values({ workspaceId: W.id, workflowId: workflow.id, versionId: flowVersion.id, triggerKey: `k-${code}`, rowId: row.id, status: "waiting", context: { title: `${n} run row` } }).returning());
  const flowStep = await one(db.insert(s.workflowSteps).values({ workspaceId: W.id, runId: flowRun.id, nodeId: "a", status: "waiting", assigneeId: owner.id }).returning());
  const failedRun = await one(db.insert(s.workflowRuns).values({ workspaceId: W.id, workflowId: workflow.id, versionId: flowVersion.id, triggerKey: `f-${code}`, status: "failed", error: `${n} run error`, finishedAt: new Date() }).returning());
  const failedStep = await one(db.insert(s.workflowSteps).values({ workspaceId: W.id, runId: failedRun.id, nodeId: "t", status: "failed", error: `${n} step error` }).returning());
  const [seen] = await db.select().from(s.pages).where(sql`id = ${row.id}`);
  Object.assign(o, { workflow: workflow.id, workflowRun: flowRun.id, workflowStep: flowStep.id, workflowFailedStep: failedStep.id, workflowSeen: createHash("sha256").update(JSON.stringify([seen.title, seen.props ?? {}, seen.computed ?? {}])).digest("hex").slice(0, 32) });
  const githubConn = await one(db.insert(s.connections).values({ workspaceId: W.id, connectorKey: "github", name: `${n} github`, createdBy: owner.id, externalId: `gh-${code}${tag}`, config: { tables: [] } }).returning());
  const tallyConn = await one(db.insert(s.connections).values({ workspaceId: W.id, connectorKey: "tally", name: `${n} tally`, createdBy: owner.id, tokenHash: hash(`zztally${code}${tag}`), config: { company: `${n} company`, everyMinutes: 60, tables: {} } }).returning());
  Object.assign(o, { githubConn: githubConn.id, tallyConn: tallyConn.id });
  Object.assign(o, { connector: slackConn.id, hookOut: hookOut.id, hookIn: hookIn.id });

  const sessionId = hash(`s-${tag}-${code}`);
  await db.insert(s.sessions).values({ id: sessionId, email: member.email, expiresAt: new Date(Date.now() + 86_400_000) });
  o.session = sessionId;

  return { o, emails, M };
}
export type World = Awaited<ReturnType<typeof seedWorld>>;

/** Every row the manifest files under this organisation, plus the meeting jobs about it, as "table\trow" lines. */
export async function snapshot(db: typeof Db, o: Ids): Promise<string[]> {
  const parts: SQL[] = MANIFEST.filter((r) => r.scope !== "global").map(
    (r) => sql`select ${sql.raw(`'${r.table}'`)} as t, x::text as r from ${sql.identifier(r.table)} x where ${scopeWhere(r.table, o.ws)}`,
  );
  parts.push(sql`select 'meeting_jobs' as t, x::text as r from meeting_jobs x where x.payload::text like ${`%${o.meeting}%`} or x.payload::text like ${`%${o.recording}%`}`);
  const rows = (await db.execute(sql.join(parts, sql` union all `))) as unknown as { t: string; r: string }[];
  return rows.map((x) => `${x.t}\t${x.r}`).sort();
}

/**
 * Removes what nothing outside this suite may pick up: the queued Drive moves and meeting jobs its calls made. Another test's (or a
 * running) worker on the same database would otherwise claim them.
 */
export async function parkJobs(db: typeof Db, ids: string[]) {
  for (const ws of ids) {
    await db.execute(sql`update file_moves set status = 'cancelled' where workspace_id = ${ws} and status = 'queued'`);
    await db.execute(sql`delete from meeting_jobs where payload::text ~ ('(' || coalesce((select string_agg(id::text, '|') from meetings where workspace_id = ${ws}), 'none') || ')')`);
  }
}

/** The rate-limit windows these organisations' people, forms, links and tokens filled. Nobody else's. */
export async function clearLimits(db: typeof Db, ids: string[], emails: string[]) {
  for (const ws of ids)
    await db.execute(sql`delete from form_rate_limits l where exists (
      select 1 from (
        select id::text as k from users where workspace_id = ${ws}
        union all select f.id::text from database_forms f join pages p on p.id = f.database_page_id where p.workspace_id = ${ws}
        union all select sl.id::text from share_links sl join pages p on p.id = sl.page_id where p.workspace_id = ${ws}
        union all select id::text from api_tokens where workspace_id = ${ws}
        union all select id::text from mcp_grants where workspace_id = ${ws}
      ) mine where position(mine.k in l.bucket) > 0)`);
  for (const e of emails) await db.execute(sql`delete from form_rate_limits where bucket = ${`login:${hashToken(e)}`}`);
}

/** Removes the organisations, and every other one an email of theirs was given (createWorkspace). `clientIds`: their MCP clients. */
export async function purgeWorlds(db: typeof Db, ids: string[], clientIds: string[] = []) {
  if (!ids.length) return;
  const list = sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
  const emails = ((await db.execute(sql`select distinct email from users where workspace_id in (${list})`)) as unknown as { email: string }[]).map((r) => r.email);
  const all = new Set(ids);
  // Every address here is a scratch one, so any organisation a call made for one of them goes too.
  for (const e of emails.filter((x) => x.startsWith("zz-") && x.endsWith("@example.com")))
    for (const r of (await db.execute(sql`select workspace_id from users where email = ${e}`)) as unknown as { workspace_id: string }[]) all.add(r.workspace_id);
  await clearLimits(db, [...all], emails);
  await parkJobs(db, [...all]);
  // One transaction, table by table across all of them: a leak that stored one organisation's id in another's row can't block the cleanup.
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
    for (const r of MANIFEST) for (const c of r.defer ?? []) for (const ws of all) await tx.execute(sql`update ${sql.identifier(r.table)} set ${sql.identifier(c)} = null where ${scopeWhere(r.table, ws)}`);
    for (const r of purgeOrder()) for (const ws of all) await tx.execute(sql`delete from ${sql.identifier(r.table)} where ${scopeWhere(r.table, ws)}`);
  });
  for (const e of emails) {
    await db.execute(sql`delete from sessions where email = ${e}`);
    await db.execute(sql`delete from login_tokens where email = ${e}`);
  }
  for (const id of clientIds) await db.execute(sql`delete from mcp_oauth_clients where client_id = ${id}`);
}

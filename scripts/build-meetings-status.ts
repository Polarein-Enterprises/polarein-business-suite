/*
 * Creates the page "7.3 Meetings — build status" under PBS ▸ PRD ▸ "7.3 — Meetings" and fills it through the collab
 * server (src/server/collab-append.ts). Idempotent: an existing page is never changed or duplicated (delete the page to
 * rebuild it). The PRD pages themselves are not touched. Run: pnpm tsx --env-file=.env scripts/build-meetings-status.ts [--apply]
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { appendBlocks, type AppendBlock } from "../src/server/collab-append";
import { db, schema } from "../src/server/db";

const TEAMSPACE_ID = "ec2d4be5-75ea-4732-af3b-380cf612af28"; // PBS
const TITLE = "7.3 Meetings — build status";
const apply = process.argv.includes("--apply");
const { pages, users } = schema;

const h = (text: string, level: 1 | 2 | 3 = 2): AppendBlock => ({ type: "heading", text, level });
const p = (text: string): AppendBlock => ({ type: "paragraph", text });
const li = (text: string): AppendBlock => ({ type: "bulletListItem", text });

const blocks: AppendBlock[] = [
  p("Status on 16 Dec 2026, after phase G (QA and hardening). Phases A to G are built and committed on main. Real provider calls (Google, Zoom, Teams, Anthropic, speech) are untested because no keys are set; tests use stubs."),
  h("What is built"),
  li("Meetings home: Live now, Today, Upcoming, Recent by day, filters, search, Ask across meetings, trash, calendar week and .ics."),
  li("Meeting page: agenda, summary, notes, action items, decisions, transcript, details; schedule, reschedule, begin recording (or notes only), cancel, move with a who-gains-and-loses preview, transfer, export to PDF."),
  li("Context and access: personal, teamspace, page or row; precedence rules; guests only see what a share allows (Share dialog, View as client)."),
  li("Attendees: multi-select picker, roles, RSVP, join link drop, opt-in email of the link."),
  li("Video links: Jitsi works with no key; Google Meet, Zoom and Teams once an admin adds keys (Settings, Keys and connections). Provider events follow reschedule and cancel."),
  li("AI notes (key needed): structured notes by note type, action-item review, routing to each teamspace's Tasks table with a New from meetings today strip."),
  li("Teamspace Meetings section, page and row Meetings list, meeting_list block."),
  h("Phase G: QA and hardening"),
  li("Walked home, schedule, reschedule, begin recording (notes only), move with preview, share dialog, action-item review, calendar week, .ics, PDF export, trash, restore and delete forever in the browser. No console errors."),
  li("Fixed: Reschedule, Move and Cancel dialogs now close at once instead of waiting for the page refresh; the Delete forever confirm names the meeting."),
  li("Hardening: every meetings service entry checked for access; guests and outsiders cannot read or change hidden parts (new test hardening.db.test.ts); phone number and recording file name hidden unless the viewer's share includes the transcript; per-person limits on Ask, AI notes, link creation, invites, email and creating meetings; the phone stub caps rate and body size."),
  li("Tests: typecheck clean, 481 unit tests pass, all eight meetings and integrations DB tests pass."),
  h("Final MT checklist (Done 17, Deferred 5)"),
  li("MT-1 to MT-8, MT-10 to MT-14, MT-16 to MT-19: Done. Real speech and AI output need keys to see live."),
  li("MT-9 Deferred: real-recording comparison of English, Hindi and Hinglish needs speech keys and recordings (scripts/stt-compare.ts is ready)."),
  li("MT-15 Deferred: timing targets need real speech and AI keys to measure."),
  li("MT-20 Deferred: native phone app is a separate project; the web app works on phone browsers."),
  li("MT-21 Deferred: voice profiles are built but need the voice service (VOICE_EMBED_URL)."),
  li("MT-22 Deferred: phone-call stub only; the phone connector is 7.9 AU-10. Uploading a recording works."),
  p("Not built, with reasons: repeating meetings (PRD has none), Present/Edit toggle (not editor pages), calendar-event context and sync of other apps' events (7.4 tables do not exist), personal Microsoft connection."),
  h("Decisions to confirm"),
  li("Client model: a guest is the client; 7.6 client companies are not built."),
  li("Emails to guests: in-app notices by default; Email the link is a per-share, opt-in button; Google sends no invitations (sendUpdates=none)."),
  li("Page context access: a meeting on a page or row gives view access to people who can open the page (off for client pages). Confirm or change."),
  li("Google connection is per person, with one OAuth client set by an admin."),
  li("New tasks: a pinned New from meetings today strip instead of changing sorts."),
  li("Upcoming meetings come from PBS only until 7.4 calendar sync exists."),
  li("MT-20 phone app stays Later."),
  li("Guests who are teamspace members get no automatic access to its meetings."),
  p("Full wording and defaults: docs/meetings/DECISIONS.md."),
  h("How to turn on keys"),
  li("Settings, Organisation, Keys and connections (admins). Anthropic key: AI notes, Ask, summaries. Deepgram or Sarvam key: speech to text. Google OAuth client: Meet links (each person then connects Google). Zoom and Microsoft Teams: one organisation app each. Jitsi needs nothing."),
  li("Each card has Test connection. Saved keys show masked and are never sent back to the browser; an environment variable is the fallback."),
  li("Details per provider: docs/meetings/ADMIN.md."),
  h("Docs"),
  li("docs/meetings/README.md: user guide."),
  li("docs/meetings/ADMIN.md: admin guide, keys, retention."),
  li("docs/meetings/DECISIONS.md: decisions with defaults."),
  li("docs/spec/7.3-build-plan.md: build plan, phase status and final checklist."),
];

const [parent] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.teamspaceId, TEAMSPACE_ID), eq(pages.title, "7.3 — Meetings"), isNull(pages.deletedAt)));
if (!parent) throw new Error('Page "7.3 — Meetings" not found in PBS.');
const where = and(eq(pages.teamspaceId, TEAMSPACE_ID), eq(pages.parentId, parent.id), eq(pages.title, TITLE), isNull(pages.deletedAt));
const [existing] = await db.select({ id: pages.id }).from(pages).where(where);
if (existing) {
  console.log(`exists: ${TITLE} [${existing.id}], left alone`);
} else if (!apply) {
  console.log(`would create: ${TITLE} under 7.3 — Meetings (${blocks.length} blocks). Add --apply.`);
} else {
  const [me] = await db.select().from(users).where(eq(users.email, process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com"));
  if (!me) throw new Error("Run pnpm db:seed first.");
  const [last] = await db.select({ p: pages.position }).from(pages).where(and(eq(pages.teamspaceId, TEAMSPACE_ID), eq(pages.parentId, parent.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
  const [row] = await db
    .insert(pages)
    .values({ workspaceId: me.workspaceId, teamspaceId: TEAMSPACE_ID, parentId: parent.id, kind: "page", title: TITLE, iconEmoji: "🎙️", position: generateKeyBetween(last?.p ?? null, null), createdBy: me.id, lastEditedBy: me.id, lastEditedAt: new Date(), updatedAt: new Date() })
    .returning({ id: pages.id });
  await appendBlocks(row.id, blocks);
  console.log(`created: ${TITLE} [${row.id}]`);
}
process.exit(0);

/*
 * Every entry point (test-support/isolation-cases.ts; completeness: isolation-coverage.test.ts) called by someone who lacks exactly
 * one thing. guest-sweep.db.test.ts does the same for a guest and a member capped at Can view; hidden columns also have a static guard.
 *   closed       a member who can't open the teamspace, page, table, row or meeting
 *   rowshare     the same member with one row shared with them (Can edit): that row and nothing around it
 *   locked       a member with Can edit; page and row body locked, table locked: the body and the columns stay as they are
 *   trashed      a member with Can edit; page, table, meeting are in Trash: nothing of them changes
 *   left         a member who was removed from the organisation (their session, API token and MCP grant are still there)
 *   hidden       a member with Full access to the table for whom every column but the titles is hidden: no name, option or value of one
 *   nosession    a member whose session has ended
 *   ended        a client whose page and view shares have run out
 *   clientfields a client with a view share on the title alone: no other field's name or value
 *   clienttrash  a client whose page and table are in Trash
 *   orgdeleted   a member of an organisation that is being deleted (only its owners may open it)
 *   links        every public link: revoked, run out, its page in Trash, its form closed, its table in Trash
 *   control      lacks nothing: shows that every text looked for is found somewhere, so a profile without findings did look
 * Skipped unless LACKS is set: LACKS=all runs every profile (15 to 20 minutes, so CI splits them: scripts/isolation-parallel.ts i/4 lacks), LACKS=closed,left some; LACKS_ONLY=<regex> some entry
 * points; LACKS_REPORT=<file> writes every finding. Example after a change to the sidebar:
 *   LACKS=closed,rowshare,left LACKS_ONLY='layout|home|getSidebar|page-tools' pnpm exec tsx --env-file=.env --test src/server/lacks-sweep.db.test.ts
 * A new entry point joins by itself (isolation-coverage.test.ts makes it a case); a new screen without an id is added to SCREENS.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ALL_CASES, MCP_CASES, V1_CASES, type Case } from "./test-support/isolation-cases";
import { build, call, docs, docWrites, jar, req, root, setDocWrites, stubs } from "./test-support/isolation-call";
import { clearLimits, marker, parkJobs, purgeWorlds, seedWorld, snapshot, type World } from "./test-support/isolation-world";
import { fakeDrive } from "./google/_fake-drive";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  setTimeout(() => process.exit(), 5000).unref();
});

const A = marker("A");
/** Screens that take no id, so isolation-cases.ts has none of them: what they list depends on the person alone. */
const SCREENS: Record<string, Case> = Object.fromEntries(
  ["layout", "(home)/page", "calendar/page", "capture/page", "inbox/page", "meetings/page", "my-day/page", "new/page", "people/page", "search/page", "teamspaces/page", "templates/page", "trash/page"].map((p) => [`src/app/(app)/${p}#page`, { args: () => [{}] } as Case]),
);
const CASES = { ...ALL_CASES, ...SCREENS };
/** Names and texts by what they belong to. Each is a whole text of the seeded organisation, so one is never found inside another. */
const TEXT = {
  space: ["space", "about", "link", "folder"],
  page: ["page(?! (template|body|two))", "page body", "child", "child body", "old body", "file\\.", "image", "proof", "pin comment", "synced", "dashboard", "widget", "drive doc", "drive folder", "review", "shown"],
  table: ["table(?! template)", "view", "personal", "linked", "form", "q\\b", "row template", "default", "source", "version", "rule"],
  otherRows: ["row two", "other table", "target row"],
  row: ["row(?! (two|template|body))", "row body", "cell"],
  fields: ["Text", "Pick", "Due", "Who", "Files", "Linked", "Calc", "Sum", "Objects", "option"],
  meeting: ["meeting", "agenda", "host", "attendee", "my note", "spoken words", "overview", "action", "suggested"],
  owners: ["my page", "trashed", "event", "calendar", "mention", "please"],
};
const secrets = (...k: (keyof typeof TEXT)[]) => k.flatMap((x) => TEXT[x]);
const everything = secrets("space", "page", "table", "otherRows", "row", "fields", "meeting", "owners");

type Sql = { (s: TemplateStringsArray, ...v: unknown[]): Promise<Record<string, unknown>[]> };
type Profile = {
  who: "member" | "guest" | "owner" | "solo";
  setup: (q: Sql, w: World) => Promise<unknown>;
  /** Texts the answer may not hold; "any" is every text of the organisation. */
  hidden: string[] | "any";
  /** Which changed rows ("table\trow") are wrong. Default: every one. */
  wrong?: (r: string, w: World) => boolean;
  only?: (key: string, link: boolean) => boolean;
};

const alone = async (q: Sql, { o }: World) => {
  const { ts, member } = o;
  await q`update teamspaces set visibility = 'private' where id = ${ts}`;
  await q`delete from teamspace_members where user_id = ${member}`;
  await q`delete from page_shares where user_id = ${member}`;
  await q`delete from meeting_attendees where user_id = ${member}`;
  await q`delete from team_members where user_id = ${member}`;
  await q`delete from share_link_redemptions where user_id = ${member}`;
  await q`delete from page_access_requests where user_id = ${member}`;
  await q`delete from drive_access_requests where requester_user_id = ${member}`;
};
const about = (w: World, ...ids: string[]) => (r: string) => ids.some((k) => r.includes(w.o[k]));
const staff = (_k: string, link: boolean) => !link;

const LINKS: Record<string, (q: Sql, w: World) => Promise<unknown>> = {
  "revoked, closed": (q, { o }) => Promise.all([q`update share_links set revoked_at = now() where id = ${o.link}`, q`update database_forms set status = 'closed', enabled = false where id = ${o.form}`, q`update invitations set revoked_at = now() where id = ${o.invitation}`]),
  "run out": (q, { o }) => Promise.all([q`update share_links set expires_at = now() - interval '1 minute' where id = ${o.link}`, q`update database_forms set accept_until = now() - interval '1 minute' where id = ${o.form}`, q`update invitations set expires_at = now() - interval '1 minute' where id = ${o.invitation}`]),
  "page and table in Trash": (q, { o }) => q`update pages set deleted_at = now(), trash_root_id = id where id in (${o.page}, ${o.db})`,
  "organisation being deleted": (q, { o }) => q`update workspaces set deleted_at = now() where id = ${o.ws}`,
};

export const PROFILES: Record<string, Profile> = {
  closed: { who: "member", setup: alone, hidden: everything, only: staff },
  rowshare: {
    who: "member", only: staff, hidden: secrets("space", "page", "table", "otherRows", "meeting", "owners"),
    setup: async (q, w) => { await alone(q, w); await q`insert into page_shares (page_id, user_id, level, created_by) values (${w.o.row}, ${w.o.member}, 'edit', ${w.o.owner})`; },
    wrong: (r, w) => !r.includes(w.o.row) && !r.includes(w.o.member),
  },
  locked: {
    who: "member", only: staff, hidden: [],
    setup: (q, { o }) => Promise.all([
      q`update pages set page_options = page_options || '{"locked":true}' where id in (${o.page}, ${o.row}, ${o.meeting})`,
      q`update pages set page_options = page_options || '{"dbLocked":true}' where id = ${o.db}`,
    ]),
    wrong: (r, { o }) => /^(database_props|database_views|page_docs)\t/.test(r) && [o.page, o.db, o.row, o.meeting].some((i) => r.includes(i)),
  },
  trashed: {
    who: "member", only: staff, hidden: ["cell", "row body", "page body", "spoken words", "overview"],
    setup: (q, { o }) => q`update pages set deleted_at = now(), deleted_by = ${o.owner}, trash_root_id = id where id in (${o.page}, ${o.child}, ${o.db}, ${o.row}, ${o.row2}, ${o.meeting}, ${o.dash})`,
    wrong: (r, w) => about(w, "page", "db", "row", "meeting", "dash", "child")(r),
  },
  left: { who: "member", only: staff, hidden: "any", setup: (q, { o }) => q`update users set active = false, removed_at = now() where id = ${o.member}` },
  hidden: {
    who: "member", only: staff, hidden: secrets("fields").concat("cell"),
    setup: (q, { o }) => q`update database_props set hidden_from = '{member,guest}' where type <> 'title' and database_page_id in (select id from pages where workspace_id = ${o.ws})`.then(() =>
      q`insert into page_shares (page_id, user_id, level, created_by) values (${o.db}, ${o.member}, 'full', ${o.owner}) on conflict do nothing`),
    wrong: (r) => r.startsWith("database_props\t"),
  },
  nosession: { who: "member", hidden: "any", only: (k, link) => !link && !(k in V1_CASES) && !(k in MCP_CASES), setup: async () => undefined },
  ended: {
    who: "guest", only: staff, hidden: everything,
    setup: (q, { o }) => Promise.all([q`update page_shares set expires_at = now() - interval '1 minute' where user_id = ${o.guest}`, q`update view_shares set expires_at = now() - interval '1 minute' where user_id = ${o.guest}`]),
  },
  clienttrash: {
    who: "guest", only: staff, hidden: ["page body", "cell", "row(?! template)", "table(?! template)"],
    setup: (q, { o }) => q`update pages set deleted_at = now(), deleted_by = ${o.owner}, trash_root_id = id where id in (${o.page}, ${o.child}, ${o.db}, ${o.row}, ${o.row2})`,
  },
  orgdeleted: { who: "member", only: staff, hidden: "any", setup: (q, { o }) => q`update workspaces set deleted_at = now(), purge_after = now() + interval '30 days' where id = ${o.ws}` },
  /** Lacks nothing: not a check, but what the texts above are found in, so a sweep that finds nothing is known to have looked. */
  control: { who: "member", only: staff, hidden: everything, setup: async () => undefined },
  clientfields: {
    who: "guest", only: staff, hidden: secrets("space", "page", "otherRows", "fields", "meeting", "owners").filter((x) => x !== "row two").concat("cell", "row body"),
    setup: async (q, { o }) => { await q`delete from page_shares where user_id = ${o.guest}`; await q`update client_view_scopes set field_ids = array[${o.pTitle}::uuid] where view_share_id = ${o.viewShare}`; },
  },
};

/**
 * Who the control looks as. Some texts only their owner is shown (own page, own note, calendar), one notification is the second
 * owner's, and two are shown only when the page asked for is the dashboard (widget titles) or the owner's own (who asked for access).
 */
const instead = (page: "dash" | "myPage", key: (k: string) => boolean): Partial<Profile> => ({ who: "owner", only: key, setup: async (_q, w) => void (w.o.page = w.o[page]) });
const CONTROL_VIEWERS: Partial<Profile>[] = [
  {},
  { who: "owner" },
  { who: "solo" },
  instead("dash", (k) => k === "src/app/(app)/p/[id]/page#page"),
  instead("myPage", (k) => k.startsWith("src/server/share-actions#")),
];

/** Rows that are the caller's own bookkeeping, whatever the call. */
const OWN_TABLES = new Set(["api_call_log", "api_tokens", "mcp_grants", "page_stats", "page_person_stats", "users", "notification_preferences", "calendar_prefs", "onboarding_state", "sessions", /* noted by the assignment pass, at any moment */ "row_person_state"]);
/**
 * Changes that were looked at and are right, by profile: the tables an entry point may change ("document" is a live page body or its
 * comments) and why. Another table, or any text read, still fails.
 */
type Allowed = Record<string, { wrote?: string[]; read?: string[]; why: string }>;
const OWN: Allowed = {
  "src/server/notification-prefs-actions#sendTestEmail": { wrote: ["outbox"], why: "a test email to themselves" },
  "src/server/org-lifecycle-actions#leaveOrganisation": { wrote: ["audit_log", "notifications"], why: "their own membership; the owners are told" },
  "src/server/session-actions#logOutSession": { wrote: ["audit_log"], why: "their own session" },
  "src/server/session-actions#logOutOtherSessions": { wrote: ["audit_log"], why: "their own sessions" },
  "src/server/settings-actions#updateProfile": { wrote: ["audit_log"], why: "their own profile" },
  "src/server/settings-actions#setAvatar": { wrote: ["audit_log"], why: "their own picture" },
};
const TEMPLATES: Allowed = Object.fromEntries(
  ["list", "create", "update", "duplicate", "move", "delete"].map((x) => [`src/server/meeting-actions#${x}MeetingTemplate${x === "list" ? "s" : ""}`, { wrote: ["meeting_templates", "workspaces"], why: "meeting templates belong to the organisation; every member edits them (meetings/templates.ts)" }]),
);
/** Made for the person or the organisation the first time a screen opens. */
const FIRST_USE = (...also: string[]) => ({ wrote: ["workspaces", "meeting_templates", "calendar_working_hours", ...also], why: "the organisation's starting templates and their own working hours, made at first use" });
Object.assign(TEMPLATES, { "src/app/(app)/calendar/page#page": FIRST_USE(), "src/app/(app)/meetings/page#page": FIRST_USE() });
const COPY = "makes a copy; the locked original stays as it is";
const COMMENT = "comments stay open on a locked page: only the body is locked";
const NEW_ROW = "writes the body of the new row it makes, which is not locked";
const UPKEEP = { wrote: ["calendar_sources", "notifications"], why: "the calendar marks a source whose table is gone and tells its maker once" };
const LANDING = { read: ["ZZQA org", "ZZQA owner"], why: "an invitation that no longer works still says who to ask for a new one" };
const REFUSED_CALL = { wrote: ["webhook_endpoints", "connector_events"], why: "the refused call is counted and logged for the owners" };
export const ALLOWED: Record<string, Allowed> = {
  closed: {
    ...OWN, ...TEMPLATES,
    "src/server/access-actions#requestAccess": { wrote: ["audit_log", "notifications", "page_access_requests"], why: "asking for access is what someone without it does" },
    "src/server/actions#createTeamspace": { wrote: ["teamspace_members", "teamspaces"], why: "a new teamspace of their own" },
    "src/server/calendar-actions#getCalendarSetupAction": { wrote: ["calendar_working_hours"], why: "their own working hours, made at first use" },
    "src/server/calendar-actions#ensureCalendarDefaultsAction": { wrote: ["calendar_working_hours"], why: "their own working hours" },
    "src/server/calendar-actions#updateCalendarPrefsAction": { wrote: ["calendar_working_hours"], why: "their own working hours" },
    "src/server/calendar-event-actions#setCalendarWorkingHours": { wrote: ["calendar_working_hours"], why: "their own working hours" },
    "src/server/component-actions#saveComponent": { wrote: ["saved_components"], why: "a new component of their own, from what they sent" },
    "src/server/mcp-grant-actions#disconnectMcpGrant": { wrote: ["audit_log"], why: "their own connected app" },
    "src/server/meeting-actions#scheduleMeeting": { wrote: ["audit_log", "meeting_attendees", "meeting_notes", "meetings", "pages"], why: "a new meeting of their own" },
  },
  rowshare: { ...TEMPLATES },
  locked: {
    "src/server/actions#duplicatePage": { wrote: ["database_views"], why: COPY },
    "src/server/copy-actions#makeCopy": { wrote: ["database_views"], why: COPY },
    "src/server/client-comments#setThreadVisibility": { wrote: ["document"], why: COMMENT },
    "src/server/share-actions#commentOp": { wrote: ["document"], why: COMMENT },
    "src/app/api/v1/pages/[id]/threads/route#POST": { wrote: ["document"], why: COMMENT },
    "src/app/api/v1/threads/[id]/comments/route#POST": { wrote: ["document"], why: COMMENT },
    "mcp#add_comment": { wrote: ["document"], why: COMMENT },
    "src/server/meeting-actions#sendActionItems": { wrote: ["document"], why: NEW_ROW },
    "src/server/meeting-actions#confirmActionItems": { wrote: ["document"], why: NEW_ROW },
    "src/server/meeting-actions#acceptSuggestion": { wrote: ["document"], why: NEW_ROW },
  },
  trashed: {
    "src/server/calendar-actions#getCalendarRangeAction": UPKEEP,
    "src/server/calendar-myday-actions#loadMyDay": UPKEEP,
    "src/server/calendar-row-actions#moveRowDate": UPKEEP,
    "src/server/calendar-row-actions#openRowFromCalendar": UPKEEP,
    "src/app/(app)/calendar/page#page": FIRST_USE("calendar_sources", "notifications"),
    "src/app/(app)/my-day/page#page": UPKEEP,
    "src/server/actions#setFavorite": { wrote: ["favorites"], why: "their own star; a page in Trash is not listed in Favorites" },
    "src/server/follow-actions#setFollow": { wrote: ["follows"], why: "their own following; nothing is sent for a page in Trash" },
  },
  hidden: Object.fromEntries(
    ["src/server/database-actions#createDatabase", "src/server/linked-view-actions#createInlineTable", "src/server/linked-view-actions#importInlineTable", "src/server/linked-view-actions#claimInlineDatabase", "src/server/relation-actions#enableSubItems", "src/server/relation-actions#enableDependencies", "src/server/subtable-actions#ensureRowTable", "src/app/api/v1/tables/[id]/fields/route#POST", "mcp#create_field"].map((k) => [k, { wrote: ["database_props"], why: "a new column or table; none that is hidden changes" }]),
  ),
  ended: OWN,
  clientfields: { ...OWN, "src/server/client-view-actions#exportView": { wrote: ["audit_log"], why: "their export of the fields they are shown is logged" } },
  clienttrash: OWN,
  links: {
    "src/server/general/invitation-actions#getInvitationLanding": LANDING,
    "src/app/invite/[token]/page#page": LANDING,
    "src/app/api/connectors/webhook/[token]/route#POST": REFUSED_CALL,
  },
};

const wanted = process.env.LACKS === "all" ? ["control", ...Object.keys(PROFILES).filter((k) => k !== "control"), "links"] : (process.env.LACKS ?? "").split(",").filter(Boolean);
test("nobody gets past the one thing they lack", { skip: !process.env.DATABASE_URL || !wanted.length, timeout: 1_800_000 }, async () => {
  for (const k of Object.keys(process.env)) if (/^(VAPID|NEXT_PUBLIC_VAPID|VEXA|NOTETAKER|GOOGLE|ANTHROPIC|SENTRY|NEXT_PUBLIC_SENTRY|RECKON|TRUST_PROXY|SMTP)/.test(k)) delete process.env[k];
  const uploads = mkdtempSync(path.join(tmpdir(), "pbs-lacks-"));
  Object.assign(process.env, { APP_SECRET: "zz-isolation-test-secret-0123456789abcdef", APP_URL: "http://localhost:3100", UPLOAD_DIR: uploads, PBS_DEV_AUTOLOGIN: "1", NEXT_PUBLIC_COLLAB_URL: "ws://127.0.0.1:9", COLLAB_URL: "ws://127.0.0.1:9", REALTIME_URL: "http://127.0.0.1:9" });
  globalThis.fetch = fakeDrive().fetch;
  stubs();
  // The stubbed page write keeps the lock check the real one starts with.
  const body = req(`${root}/src/server/collab-append.ts`) as { refuseLocked: (id: string) => Promise<void>; appendBlocks: (id: string, ...a: unknown[]) => Promise<void> };
  const write = body.appendBlocks;
  body.appendBlocks = async (id, ...a) => { await body.refuseLocked(id); await write(id, ...a); };
  const { db } = req(`${root}/src/server/db/index.ts`) as typeof import("./db");
  const q = db.$client as unknown as Sql;
  const only = process.env.LACKS_ONLY ? new RegExp(process.env.LACKS_ONLY) : null;
  const made: string[] = [], worlds: World[] = [], findings: string[] = [];
  const seen = new Set<string>();
  let calls = 0;
  const runs = wanted.flatMap((name): [string, Profile][] => {
    if (name === "links") return Object.entries(LINKS).map(([state, setup]) => [`links (${state})`, { who: "guest", setup, hidden: "any", only: (_k, link) => link }]);
    assert.ok(PROFILES[name], `no profile ${name}`);
    if (name === "control") return CONTROL_VIEWERS.map((v): [string, Profile] => [name, { ...PROFILES.control, ...v }]);
    return [[name, PROFILES[name]]];
  });
  try {
    for (const [name, p] of runs) {
      const fresh = async () => {
        const w = await seedWorld(db, "A", `zz-lacks-${Date.now()}-${worlds.length}@example.com`, uploads, made);
        worlds.push(w);
        const actor = w.o[p.who];
        await q`update api_tokens set owner_id = ${actor}, created_by = ${actor} where workspace_id = ${w.o.ws}`;
        await q`update mcp_grants set user_id = ${actor} where workspace_id = ${w.o.ws}`;
        if (p.who === "guest") await q`update workspaces set settings = settings || '{"org.security":{"clientMaxLevel":"edit"}}'::jsonb where id = ${w.o.ws}`;
        await p.setup(q, w);
        return w;
      };
      let w = await fresh();
      let rows = await snapshot(db, w.o);
      for (const [key, cs] of Object.entries(CASES)) {
        if ((only && !only.test(key)) || !(p.only ?? staff)(key, Boolean(cs.link))) continue;
        for (const k of Object.keys(jar)) delete jar[k];
        jar.pbs_ws = w.o.ws;
        process.env.PBS_DEV_USER_EMAIL = w.emails[p.who];
        if (name === "nosession") {
          delete process.env.PBS_DEV_AUTOLOGIN;
          const { SESSION_COOKIE, hashToken } = req(`${root}/src/lib/auth.ts`) as { SESSION_COOKIE: string; hashToken: (t: string) => string };
          jar[SESSION_COOKIE] = "zz-ended-session";
          await q`insert into sessions (id, email, expires_at) values (${hashToken("zz-ended-session")}, ${w.emails.member}, now() - interval '1 minute') on conflict (id) do update set email = excluded.email, expires_at = excluded.expires_at`;
        } else process.env.PBS_DEV_AUTOLOGIN = "1";
        setDocWrites([]);
        docs.clear();
        await clearLimits(db, [w.o.ws], Object.values(w.emails));
        await parkJobs(db, [w.o.ws]);
        const out = await call(key, build(cs, () => w).args, w.o);
        if (!out) continue;
        calls++;
        const now = await snapshot(db, w.o);
        const is = new Set(now), was = new Set(rows);
        // A leftover API token being paused is the refusal working.
        const changed = [...rows.filter((r) => !is.has(r)), ...now.filter((r) => !was.has(r))].filter((r) => !OWN_TABLES.has(r.split("\t")[0]) && !r.includes("api_token.paused"));
        const wrong = changed.filter((r) => (p.wrong ? p.wrong(r, w) : true));
        const wroteDoc = docWrites.filter((d) => !p.wrong || p.wrong(`page_docs\t${d}`, w));
        const may = ALLOWED[name.split(" ")[0]]?.[key];
        const tables = [...new Set([...wrong.map((r) => r.split("\t")[0]), ...(wroteDoc.length ? ["document"] : [])])];
        const add = (what: string) => void findings.push(`${name} ${key} ${what}`);
        if (name !== "control" && tables.some((t) => !may?.wrote?.includes(t))) add(`WROTE ${[...new Set(wrong.map((r) => r.split("\t")[0]))].join(",")}${wroteDoc.length ? " +document" : ""} :: ${wrong.map((r) => r.slice(0, 220)).join(" | ").slice(0, 700)}`);
        const read = p.hidden === "any" ? [...new Set(out.text.match(new RegExp(`${A} [^"<\\\\]{0,24}`, "g")) ?? [])].slice(0, 8) : p.hidden.filter((h) => new RegExp(`${A} ${h}`).test(out.text));
        if (name === "control") read.forEach((x) => seen.add(x));
        else if (read.some((x) => !may?.read?.some((y) => x.includes(y)))) add(`READ ${read.join(", ")}`);
        rows = now;
        if (changed.length || docWrites.length) {
          w = await fresh();
          rows = await snapshot(db, w.o);
        }
      }
    }
  } finally {
    if (process.env.LACKS_REPORT) writeFileSync(process.env.LACKS_REPORT, findings.join("\n"));
    await purgeWorlds(db, made, worlds.map((w) => w.o.clientId));
    rmSync(uploads, { recursive: true, force: true });
  }
  if (wanted.includes("control") && !only) findings.push(...everything.filter((x) => !seen.has(x)).map((x) => `control: "${x}" is found nowhere, so no profile can notice it`));
  console.log(`${calls} calls`);
  assert.deepEqual(findings, []);
});

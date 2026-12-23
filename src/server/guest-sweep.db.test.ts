/*
 * 7.6: every entry point (test-support/isolation-cases.ts; completeness: isolation-coverage.test.ts) called with the
 * organisation's own ids by a guest, and by a member capped at Can view. Neither may change anything but their own things
 * (the lists below, each with its reason), and a guest is never answered with a name of something not shared with them.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/guest-sweep.db.test.ts
 * SWEEP_REPORT=<file> writes every finding.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ALL_CASES } from "./test-support/isolation-cases";
import { build, call, docs, docWrites, jar, req, root, setDocWrites, stubs } from "./test-support/isolation-call";
import { clearLimits, marker, parkJobs, purgeWorlds, seedWorld, snapshot, type World } from "./test-support/isolation-world";
import { fakeDrive } from "./google/_fake-drive";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  setTimeout(() => process.exit(), 5000).unref();
});

test("guests and view-capped members change nothing of others", { skip: !process.env.DATABASE_URL || !process.env.SWEEP, timeout: 600_000 }, async () => {
  for (const k of Object.keys(process.env)) if (/^(VAPID|NEXT_PUBLIC_VAPID|VEXA|NOTETAKER|GOOGLE|ANTHROPIC|SENTRY|NEXT_PUBLIC_SENTRY|RECKON|TRUST_PROXY|SMTP)/.test(k)) delete process.env[k];
  const uploads = mkdtempSync(path.join(tmpdir(), "pbs-sweep-"));
  Object.assign(process.env, { APP_SECRET: "zz-isolation-test-secret-0123456789abcdef", APP_URL: "http://localhost:3100", UPLOAD_DIR: uploads, PBS_DEV_AUTOLOGIN: "1", NEXT_PUBLIC_COLLAB_URL: "ws://127.0.0.1:9", COLLAB_URL: "ws://127.0.0.1:9", COLLAB_PORT: "9" });
  globalThis.fetch = fakeDrive().fetch;
  stubs();
  const { db } = req(`${root}/src/server/db/index.ts`) as typeof import("./db");

  const made: string[] = [];
  const worlds: World[] = [];
  const findings: string[] = [];
  try {
    for (const who of ["guest", "viewer"] as const) {
      const fresh = async () => {
        const w = await seedWorld(db, "A", `zz-sweep-${Date.now()}-${worlds.length}@example.com`, uploads, made);
        worlds.push(w);
        const { guest, member, ts, page, meeting } = w.o;
        if (who === "guest") {
          await db.$client`insert into teamspace_members (teamspace_id, user_id, role, sidebar_position) values (${ts}, ${guest}, 'member', 'a0') on conflict do nothing`;
          await db.$client`update workspaces set settings = settings || '{"org.security":{"clientMaxLevel":"edit"}}'::jsonb where id = ${w.o.ws}`;
        } else {
          await db.$client`update teamspaces set member_level = 'view' where id = ${ts}`;
          await db.$client`delete from page_shares where user_id = ${member} and page_id in (${page}, ${meeting})`;
          await db.$client`delete from meeting_attendees where user_id = ${member}`;
          await db.$client`delete from team_members where user_id = ${member}`;
          await db.$client`delete from share_link_redemptions where user_id = ${member}`;
          await db.$client`delete from page_access_requests where user_id = ${member}`;
        }
        // The v1 API and MCP act as their token's owner: make that the person being tried.
        const actor = who === "guest" ? guest : member;
        await db.$client`update api_tokens set owner_id = ${actor}, created_by = ${actor} where workspace_id = ${w.o.ws}`;
        await db.$client`update mcp_grants set user_id = ${actor} where workspace_id = ${w.o.ws}`;
        return w;
      };
      let w = await fresh();
      let rows = await snapshot(db, w.o);
      for (const [key, cs] of Object.entries(ALL_CASES)) {
        if (cs.link) continue; // a public link's token is its own grant
        for (const k of Object.keys(jar)) delete jar[k];
        jar.pbs_ws = w.o.ws;
        process.env.PBS_DEV_USER_EMAIL = w.emails[who === "guest" ? "guest" : "member"];
        setDocWrites([]);
        docs.clear();
        await clearLimits(db, [w.o.ws], Object.values(w.emails));
        await parkJobs(db, [w.o.ws]);
        const out = await call(key, build(cs, () => w).args, w.o);
        if (!out) continue;
        const now = await snapshot(db, w.o);
        const is = new Set(now), was = new Set(rows);
        const gone = rows.filter((r) => !is.has(r)), added = now.filter((r) => !was.has(r) && !r.includes("api_token.paused")); // a guest's leftover API token being paused is the refusal working
        const tables = [...new Set([...gone, ...added].map((r) => r.split("\t")[0]))].filter((t) => !OWN_TABLES.has(t));
        const changed = tables.length > 0 || docWrites.length > 0;
        if (changed && !MAY_WRITE[who].has(key)) findings.push(`${who} ${key} wrote ${tables.join(",")}${docWrites.length ? " +document" : ""} :: ${[...added, ...gone].filter((r) => tables.includes(r.split("\t")[0])).map((r) => r.slice(0, 200)).join(" | ")}`);
        if (who === "guest" && !MAY_NAME.has(key)) {
          const read = HIDDEN.map((h) => `${marker("A")} ${h}`).filter((n) => out.text.includes(n));
          if (read.length) findings.push(`${who} ${key} read ${read.join(", ")}`);
        }
        rows = now;
        // A write that was found must not change what the next call is tried against.
        if (changed && (!MAY_WRITE[who].has(key) || UNSEATS.test(key))) {
          w = await fresh();
          rows = await snapshot(db, w.o);
        }
      }
    }
  } finally {
    if (process.env.SWEEP_REPORT) writeFileSync(process.env.SWEEP_REPORT, findings.join("\n"));
    await purgeWorlds(db, made, worlds.map((w) => w.o.clientId));
    rmSync(uploads, { recursive: true, force: true });
  }
  assert.deepEqual(findings, []);
});

/** Rows that are the caller's own bookkeeping, whatever the call. */
const OWN_TABLES = new Set(["api_call_log", "api_tokens", "mcp_grants", "page_stats", "page_person_stats"]); // last used, and the caller's own visit
/** Entry points that may write for each: their own things only. */
const OWN = [
  // My own favourites, home, sidebar, profile, preferences, sessions; a test email to myself; leaving the organisation.
  "actions#setFavorite", "home-actions#saveHomeLayout", "sidebar-actions#openedPage", "sidebar-actions#saveSidebarSections",
  "settings-actions#updateProfile", "settings-actions#setAvatar", "notification-prefs-actions#getNotificationPreferences",
  "notification-prefs-actions#updateNotificationPreferences", "notification-prefs-actions#resetNotificationPreferences",
  "notification-prefs-actions#previewDigest", "notification-prefs-actions#sendTestEmail", "session-actions#logOutSession",
  "session-actions#logOutOtherSessions", "org-lifecycle-actions#leaveOrganisation",
];
const MEMBER_OWN = [
  // Still allowed at Can view: my own teamspace row (title, leaving), calendar, follows, reminders and welcome; my own
  // meetings; things of the organisation that any member manages (saved blocks, meeting templates, a new teamspace);
  // and sending or exporting a page I can view.
  "actions#createTeamspace", "actions#removeTeamspaceMember", "member-actions#setTeamspaceMember",
  "calendar-actions#getCalendarSetupAction", "calendar-actions#ensureCalendarDefaultsAction", "calendar-actions#updateCalendarPrefsAction",
  "calendar-event-actions#setCalendarWorkingHours", "calendar-source-actions#setSourceHidden", "component-actions#saveComponent",
  "follow-actions#setFollow", "reminder-actions#setDateReminder", "general/general-settings-actions#saveMyGeneralSettings",
  "general/welcome-actions#resetWelcome", "meeting-actions#startMeeting", "meeting-actions#scheduleMeeting",
  "meeting-actions#listMeetingTemplates", "meeting-actions#createMeetingTemplate", "meeting-actions#updateMeetingTemplate",
  "meeting-actions#duplicateMeetingTemplate", "meeting-actions#moveMeetingTemplate", "meeting-actions#deleteMeetingTemplate",
  "send-actions#sendItem", "mcp-grant-actions#disconnectMcpGrant", "general/welcome-actions#dismissTip",
];
const action = (k: string) => `src/server/${k}`;
const MAY_WRITE = {
  guest: new Set([...OWN.map(action), action("client-view-actions#exportView")]), // shared with them with export on
  viewer: new Set([...OWN, ...MEMBER_OWN].map(action).concat("src/app/api/databases/[id]/export/route#GET", "src/app/(print)/meetings/[id]/export/page#page")),
};
/** Calls after which the person is no longer who they were, so the next one needs a fresh organisation. */
const UNSEATS = /leaveOrganisation|removeTeamspaceMember|logOut/;
/** Names (after the organisation's marker) of things never shared with the guest. */
const HIDDEN = ["space", "closed", "other table", "my page", "trashed", "child", "dashboard", "component", "table template", "page template", "target", "role", "member", "team", "shared option", "link"];
const MAY_NAME = new Set<string>();

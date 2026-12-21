/*
 * Seeds the Polarein workspace, its org and a General teamspace (PBS_DEMO=1 adds a second "Demo workspace" for
 * PBS_DEV_USER_EMAIL). Safe to re-run: people are matched by workspace and email and updated.
 * Source for the org: Notion "People & Roles" (Master Performance OS), read 14 Dec 2026.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { db, schema } from "../src/server/db";
import { devUserEmail } from "./dev-user";

const email = devUserEmail();

const ORG: { name: string; email: string; jobTitle: string; employeeId?: string }[] = [
  { name: "Rohit Kansal", email: "rohit@polarein.com", jobTitle: "CEO", employeeId: "EMP-10" },
  { name: "Madhav Agarwal", email: "madhav@polarein.com", jobTitle: "COO", employeeId: "EMP-11" },
  { name: "Chaitanya Yadav", email: "chaitanya@polarein.com", jobTitle: "CTO", employeeId: "EMP-8" },
  { name: "Shresth Soni", email: "shresth@polarein.com", jobTitle: "Creative Director", employeeId: "EMP-9" },
  { name: "Arnav Vats", email: "arnav@polarein.com", jobTitle: "Tech Lead", employeeId: "EMP-7" },
  { name: "Nishchay Khanna", email: "nishchay.khanna@polarein.com", jobTitle: "Software Developer", employeeId: "EMP-12" },
  { name: "Aman Raj", email: "aman.raj@polarein.com", jobTitle: "Tech Intern" },
  { name: "Utsah Raj Mayank", email: "utsah.raj@polarein.com", jobTitle: "Tech Intern" },
  { name: "Ambika Sharma", email: "ambika.sharma@polarein.com", jobTitle: "Design intern" },
  { name: "Piyush Chauhan", email: "piyush.chauhan@polarein.com", jobTitle: "Video Editor Intern" },
];

/** A workspace with me as its first person, a General teamspace I own and a Welcome page. */
async function newWorkspace(name: string) {
  const [ws] = await db.insert(schema.workspaces).values({ name }).returning();
  const [me] = await db.insert(schema.users).values({ workspaceId: ws.id, email, name: ORG.find((p) => p.email === email)?.name ?? email }).returning();
  const [ts] = await db.insert(schema.teamspaces).values({ workspaceId: ws.id, name: "General", iconEmoji: "🏢", createdBy: me.id }).returning();
  await db.insert(schema.teamspaceMembers).values({ teamspaceId: ts.id, userId: me.id, role: "owner", sidebarPosition: generateKeyBetween(null, null) });
  await db.insert(schema.pages).values({ workspaceId: ws.id, teamspaceId: ts.id, title: "Welcome", iconEmoji: "👋", position: generateKeyBetween(null, null), createdBy: me.id });
  return me;
}

// My oldest users row is the original workspace (the same email can be in several since 7.0/7.6).
let [user] = await db.select().from(schema.users).where(eq(schema.users.email, email)).orderBy(asc(schema.users.createdAt)).limit(1);
if (!user) {
  user = await newWorkspace("Polarein Enterprises");
  console.log("Seeded workspace, user and General teamspace");
} else console.log("Workspace already seeded");

// PBS_DEMO=1: a second workspace to try the workspace switcher with. Never made by default.
if (process.env.PBS_DEMO === "1") {
  const [demo] = await db
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .innerJoin(schema.users, eq(schema.users.workspaceId, schema.workspaces.id))
    .where(and(eq(schema.workspaces.name, "Demo workspace"), eq(schema.users.email, email)));
  if (!demo) await newWorkspace("Demo workspace");
  console.log(demo ? "Demo workspace already seeded" : "Seeded Demo workspace");
}

await db
  .insert(schema.users)
  .values(ORG.map((p) => ({ ...p, workspaceId: user.workspaceId, employeeId: p.employeeId ?? null })))
  .onConflictDoUpdate({
    target: [schema.users.workspaceId, schema.users.email],
    set: { name: sql`excluded.name`, jobTitle: sql`excluded.job_title`, employeeId: sql`excluded.employee_id`, active: true },
  });
console.log(`Org: ${ORG.length} people`);
process.exit(0);

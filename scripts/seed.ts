/*
 * Seeds the one workspace (tenancy is deferred), the Polarein org and a General teamspace. Safe to re-run:
 * people are matched by email and updated.
 * Source for the org: Notion "People & Roles" (Master Performance OS), read 14 Dec 2026.
 */
import { eq, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { db, schema } from "../src/server/db";

const email = process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com";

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

let [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
if (!user) {
  const [ws] = await db.insert(schema.workspaces).values({ name: "Polarein Enterprises" }).returning();
  [user] = await db.insert(schema.users).values({ workspaceId: ws.id, email, name: ORG.find((p) => p.email === email)?.name ?? email }).returning();
  const [ts] = await db
    .insert(schema.teamspaces)
    .values({ workspaceId: ws.id, name: "General", iconEmoji: "🏢", createdBy: user.id })
    .returning();
  await db.insert(schema.teamspaceMembers).values({ teamspaceId: ts.id, userId: user.id, role: "owner", sidebarPosition: generateKeyBetween(null, null) });
  await db.insert(schema.pages).values({ workspaceId: ws.id, teamspaceId: ts.id, title: "Welcome", iconEmoji: "👋", position: generateKeyBetween(null, null), createdBy: user.id });
  console.log("Seeded workspace, user and General teamspace");
} else console.log("Workspace already seeded");

await db
  .insert(schema.users)
  .values(ORG.map((p) => ({ ...p, workspaceId: user.workspaceId, employeeId: p.employeeId ?? null })))
  .onConflictDoUpdate({
    target: schema.users.email,
    set: { name: sql`excluded.name`, jobTitle: sql`excluded.job_title`, employeeId: sql`excluded.employee_id`, active: true },
  });
console.log(`Org: ${ORG.length} people`);
process.exit(0);

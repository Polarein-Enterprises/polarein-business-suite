/* Seeds the one workspace and the dev person (tenancy and sign-in are deferred). Safe to re-run. */
import { eq } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { db, schema } from "../src/server/db";

const email = process.env.PBS_DEV_USER_EMAIL ?? "aman@polarein.com";

let [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
if (!user) {
  const [ws] = await db.insert(schema.workspaces).values({ name: "Polarein Enterprises" }).returning();
  [user] = await db.insert(schema.users).values({ workspaceId: ws.id, email, name: "Aman" }).returning();
  const [ts] = await db
    .insert(schema.teamspaces)
    .values({ workspaceId: ws.id, name: "General", iconEmoji: "🏢", createdBy: user.id })
    .returning();
  await db.insert(schema.teamspaceMembers).values({ teamspaceId: ts.id, userId: user.id, role: "owner", sidebarPosition: generateKeyBetween(null, null) });
  await db.insert(schema.pages).values({ workspaceId: ws.id, teamspaceId: ts.id, title: "Welcome", iconEmoji: "👋", position: generateKeyBetween(null, null), createdBy: user.id });
  console.log("Seeded workspace, user and General teamspace");
} else console.log("Already seeded");
process.exit(0);

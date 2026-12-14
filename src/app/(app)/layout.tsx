import { Shell } from "@/components/shell/Shell";
import { getSidebar } from "@/server/pages";
import { getCurrentUser } from "@/server/session";
import { db, schema } from "@/server/db";
import { eq } from "drizzle-orm";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  const [sidebar, [ws]] = await Promise.all([getSidebar(user), db.select({ name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId))]);
  return (
    <Shell sidebar={sidebar} workspaceName={ws?.name ?? ""} userName={user.name}>
      {children}
    </Shell>
  );
}

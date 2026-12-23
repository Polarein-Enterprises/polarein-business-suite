/*
 * For table-writes.db.test.ts: one field change in a process of its own, so the test can kill it half way.
 * ZZ_USER (user id), ZZ_PROP (column id), ZZ_ACTION: "retype" (to ZZ_TO, else text) or "delete".
 */
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
let me: unknown;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, refresh: () => {}, unstable_cache: (fn: unknown) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

async function main() {
  const { db, schema } = req(`${process.cwd()}/src/server/db/index.ts`) as typeof import("../db");
  const A = req(`${process.cwd()}/src/server/database-actions.ts`) as typeof import("../database-actions");
  [me] = await db.select().from(schema.users).where(eq(schema.users.id, process.env.ZZ_USER!));
  const { withWorkspace } = req(`${process.cwd()}/src/server/db/tenant.ts`) as typeof import("../db/tenant");
  const out = await withWorkspace((me as { workspaceId: string }).workspaceId, () =>
    process.env.ZZ_ACTION === "delete" ? A.deleteProp(process.env.ZZ_PROP!, true) : A.changePropType(process.env.ZZ_PROP!, (process.env.ZZ_TO ?? "text") as never, true),
  );
  console.log(JSON.stringify(out));
}
void main().then(() => process.exit(0));

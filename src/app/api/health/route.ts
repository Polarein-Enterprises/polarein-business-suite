import { sql } from "drizzle-orm";
import { db } from "@/server/db";

/** 7.8 GP-2: is the service up (app answering, database reachable)? Public, so it says nothing else; never cached. */
export const dynamic = "force-dynamic";

export async function GET() {
  let timer: NodeJS.Timeout | undefined;
  const ok = await Promise.race([
    db.execute(sql`select 1`).then(() => true, () => false),
    new Promise<boolean>((resolve) => (timer = setTimeout(resolve, 3000, false))),
  ]);
  clearTimeout(timer);
  return Response.json({ ok }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

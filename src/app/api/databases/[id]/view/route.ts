/*
 * GET /api/databases/<id>/view?v=&q=&more=&from=&to=: what an open table page shows, run again. A route and not a server
 * function, so it runs beside the next edit instead of ahead of it (server functions queue), and renders nothing else.
 * Needs view access, as the page does.
 */
import { z } from "zod";
import { AppError, getPage } from "@/server/pages";
import { getCurrentUser } from "@/server/session";
import { tableViewData } from "@/server/table-view-data";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const headers = { "cache-control": "private, no-store" };
  try {
    if (!z.uuid().safeParse(id).success) throw new AppError("NOT_FOUND", "Not found");
    const user = await getCurrentUser();
    const { page, level } = await getPage(user, id);
    if (page.kind !== "database" || page.deletedAt) throw new AppError("NOT_FOUND", "Not found");
    const q = new URL(request.url).searchParams;
    const sp = { v: q.get("v") ?? undefined, q: q.get("q") ?? undefined, more: q.getAll("more"), from: q.get("from") ?? undefined, to: q.get("to") ?? undefined };
    return Response.json({ ...(await tableViewData(user, id, sp)), level }, { headers });
  } catch (e) {
    if (e instanceof AppError) return new Response(null, { status: e.code === "NOT_FOUND" ? 404 : 403, headers });
    throw e;
  }
}

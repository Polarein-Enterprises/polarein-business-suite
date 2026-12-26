import { getCurrentUser } from "@/server/session";
import { overridesSchema } from "./config";
import { reckonAnswer } from "./server";

const STATUS = { ready: 200, hidden: 200, too_big: 200, unavailable: 404 };
const MAX_BODY = 100_000;

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await getCurrentUser();
  if (Number(request.headers.get("content-length")) > MAX_BODY) return new Response(null, { status: 413 });
  const corrected = overridesSchema.safeParse(await request.json().catch(() => null));
  if (!corrected.success) return new Response(null, { status: 400 });
  const answer = await reckonAnswer(user, id, corrected.data);
  return Response.json(answer, { status: STATUS[answer.state], headers: { "cache-control": "private, no-store" } });
}

/*
 * POST /api/meetings/voice?consent=1: the ~30-second voice profile sample (MT-21), body = audio bytes, recorded after
 * the consent screen in Settings ▸ Voice profile. Stored per workspace; the embedding is made by the voice service.
 */
import { saveVoiceSample } from "@/server/meetings/admin";
import { MeetingError } from "@/server/meetings/core";
import { getCurrentUser } from "@/server/session";

export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 8 * 1024 * 1024) return Response.json({ error: "The sample is too long." }, { status: 413 });
  try {
    const user = await getCurrentUser();
    await saveVoiceSample(user, { consent: new URL(request.url).searchParams.get("consent") === "1", bytes: new Uint8Array(await request.arrayBuffer()), mime: request.headers.get("content-type") ?? "audio/webm" });
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof MeetingError) return Response.json({ error: e.message }, { status: e.code === "FORBIDDEN" ? 403 : 400 });
    throw e;
  }
}

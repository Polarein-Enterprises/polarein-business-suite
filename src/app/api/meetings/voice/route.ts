/*
 * POST /api/meetings/voice?consent=1: the ~30-second voice profile sample (MT-21), body = audio bytes, recorded after
 * the consent screen in Settings ▸ Voice profile. Stored per workspace; the embedding is made by the voice service.
 */
import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { saveVoiceSample } from "@/server/meetings/admin";
import { MeetingError } from "@/server/meetings/core";
import { assertSameOrigin } from "@/server/assert-origin";
import { getCurrentUser } from "@/server/session";

const MAX_SAMPLE = 8 * 1024 * 1024;
const TOO_LONG = () => Response.json({ error: "The sample is too long." }, { status: 413 });

export async function POST(request: Request) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  try {
    const user = await getCurrentUser(); // signed in before any body is read
    if (Number(request.headers.get("content-length") ?? 0) > MAX_SAMPLE) return TOO_LONG();
    await saveVoiceSample(user, { consent: new URL(request.url).searchParams.get("consent") === "1", bytes: await cappedBytes(request, MAX_SAMPLE), mime: request.headers.get("content-type") ?? "audio/webm" });
    return Response.json({ ok: true });
  } catch (e) {
    if (isTooLarge(e)) return TOO_LONG();
    if (e instanceof MeetingError) return Response.json({ error: e.message }, { status: e.code === "FORBIDDEN" ? 403 : 400 });
    throw e;
  }
}

/*
 * The speech engine as the app sees it: local Whisper (+ sherpa-onnx), configured by env (docs/meetings/ADMIN.md).
 * The adapters live in server/stt. A transcript saved under a retired provider id reads as "whisper".
 */
import { whisperAvailable } from "../../../server/stt/whisper";
import { fakeAllowed, getSpeechProvider as envProvider, type ProviderId } from "../../../server/stt";
export { fakeAllowed, SttError, type ProviderId, type SttSegment } from "../../../server/stt";

export async function configuredProviders(_workspaceId?: string): Promise<ProviderId[]> {
  const out: ProviderId[] = [];
  if (whisperAvailable()) out.push("whisper");
  if (fakeAllowed()) out.push("dev-fake");
  return out;
}

/** A stored provider id (a transcript row) -> one that exists now. */
export const knownProvider = (id: string): ProviderId => (id === "dev-fake" ? "dev-fake" : "whisper");

export async function getSpeechProvider(_workspaceId: string, id: string) {
  return envProvider(knownProvider(id));
}

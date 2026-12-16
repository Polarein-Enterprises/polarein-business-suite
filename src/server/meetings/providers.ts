/*
 * The speech services as the app sees them. A key saved in Settings ▸ Keys & connections wins over the environment
 * variable (src/server/integrations.ts); the adapters themselves live in server/stt.
 */
import { getCredential } from "../integrations";
import { createDeepgram } from "../../../server/stt/deepgram";
import { createSarvam } from "../../../server/stt/sarvam";
import { whisperAvailable } from "../../../server/stt/whisper";
import { fakeAllowed, getSpeechProvider as envProvider, type ProviderId } from "../../../server/stt";
export { fakeAllowed, SttError, type ProviderId, type SttSegment } from "../../../server/stt";

export async function configuredProviders(workspaceId: string): Promise<ProviderId[]> {
  const out: ProviderId[] = [];
  if (await getCredential(workspaceId, "deepgram")) out.push("deepgram");
  if (await getCredential(workspaceId, "sarvam")) out.push("sarvam");
  if (whisperAvailable()) out.push("whisper"); // free, on this server: after the paid ones so a saved key wins
  if (fakeAllowed()) out.push("dev-fake");
  return out;
}

export async function getSpeechProvider(workspaceId: string, id: ProviderId) {
  const key = id === "deepgram" || id === "sarvam" ? (await getCredential(workspaceId, id))?.values.apiKey : undefined;
  if (key) return id === "deepgram" ? createDeepgram({ apiKey: key }) : createSarvam({ apiKey: key });
  return envProvider(id);
}

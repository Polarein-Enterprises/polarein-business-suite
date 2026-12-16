// Entry point: the rest of the app only calls getSpeechProvider(meeting_settings.stt_provider).
import { createDeepgram } from './deepgram';
import { createFake } from './fake';
import { createSarvam } from './sarvam';
import { createWhisper, whisperAvailable } from './whisper';
import { SttError, type ProviderId, type SpeechProvider } from './types';

export * from './types';

export const fakeAllowed = () => process.env.NODE_ENV !== 'production' && process.env.PBS_STT_FAKE === '1';

const make: Record<ProviderId, () => SpeechProvider> = { deepgram: createDeepgram, sarvam: createSarvam, whisper: createWhisper, 'dev-fake': createFake };
const cache = new Map<ProviderId, SpeechProvider>();

export function getSpeechProvider(id: ProviderId): SpeechProvider {
  if (!(id in make)) throw new SttError('unknown_provider', `Unknown speech provider: ${id}`, false);
  if (id === 'dev-fake' && !fakeAllowed()) throw new SttError('not_configured', 'dev-fake needs PBS_STT_FAKE=1 outside production', false);
  let p = cache.get(id);
  if (!p) cache.set(id, (p = make[id]()));
  return p;
}

export function configuredProviders(): ProviderId[] {
  const out: ProviderId[] = [];
  if (process.env.DEEPGRAM_API_KEY) out.push('deepgram');
  if (process.env.SARVAM_API_KEY) out.push('sarvam');
  if (whisperAvailable()) out.push('whisper');
  if (fakeAllowed()) out.push('dev-fake');
  return out;
}

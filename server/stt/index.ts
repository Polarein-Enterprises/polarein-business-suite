// Entry point: the rest of the app only calls getSpeechProvider(meeting_settings.stt_provider).
// Local Whisper (whisper.cpp + sherpa-onnx) is the only real engine; dev-fake is test-only.
import { createFake } from './fake';
import { createWhisper, whisperAvailable } from './whisper';
import { SttError, type ProviderId, type SpeechProvider } from './types';

export * from './types';

export const fakeAllowed = () => process.env.NODE_ENV !== 'production' && process.env.PBS_STT_FAKE === '1';

const make: Record<ProviderId, () => SpeechProvider> = { whisper: createWhisper, 'dev-fake': createFake };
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
  if (whisperAvailable()) out.push('whisper');
  if (fakeAllowed()) out.push('dev-fake');
  return out;
}

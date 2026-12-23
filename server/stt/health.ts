// What is installed and running for local transcription, for Settings ▸ Meetings and the admin status line.
// A missing piece says what to do (scripts/setup-transcription.sh). `speechTest` runs the whole path once.
import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { modelInfo, sttSettings } from './settings';
import { cliFound, wavBytes, whisperBin, whisperAvailable, transcribePcm } from './whisper';
import { embeddingAvailable, sherpaHealth, vadAvailable } from './sherpa';
import { diarizationAvailable } from './diarize';
import { ensureServer, fasterWhisper, serverBin, serverIsRemote, serverPid, serverStats, serverUrl } from './whisper-server';

const exec = promisify(execFile);
export const SETUP_HINT = process.env.DEPLOYMENT === 'dedicated'
  ? 'On the server, run: sudo deploy/polarein speech-models'
  : 'Run scripts/setup-transcription.sh on the server, put the lines it prints in .env, and restart.';
export type Check = { id: string; label: string; ok: boolean; detail: string };
export type SpeechHealth = { ok: boolean; checks: Check[]; hint: string | null };

const size = (p?: string) => {
  try {
    accessSync(p!, constants.R_OK);
    return `${Math.round(statSync(p!).size / 1e6)} MB`;
  } catch {
    return null;
  }
};

async function cliVersion(): Promise<string> {
  try {
    await exec(whisperBin(), ['--version'], { timeout: 10_000 });
    return '';
  } catch (e) {
    return /version: ([\w.]+)/.exec(String((e as { stderr?: string; stdout?: string }).stderr) + String((e as { stdout?: string }).stdout))?.[1] ?? '';
  }
}

async function serverUp(): Promise<boolean> {
  try {
    return (await fetch(`${serverUrl()}/`, { signal: AbortSignal.timeout(1500) })).status < 500;
  } catch {
    return false;
  }
}

/** Binary, model, server, VAD, speaker models: present or not, with versions. Does not start anything. */
export async function speechHealth(env = process.env): Promise<SpeechHealth> {
  const checks: Check[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, ok, detail });
  const remote = serverIsRemote(env);
  const fw = fasterWhisper(env);
  if (fw && !remote) {
    const m = size(`${env.WHISPER_MODEL}/model.bin`);
    add('model', 'Speech model', Boolean(m), m ? `${env.WHISPER_MODEL!.split('/').pop()}, ${m}` : 'not found (WHISPER_MODEL)');
    const h = sttSettings('hinglish', env).model;
    const main = env.WHISPER_MODEL?.split('/').pop() ?? '';
    const used = h ? size(`${path.join(path.dirname(env.WHISPER_MODEL ?? ''), h)}/model.bin`) : null;
    add('hinglish', 'Hinglish meetings use', Boolean(used), used ? `${modelInfo(h!, env)?.name ?? h}, ${used}` : h ? `${h} (WHISPER_MODEL_HINGLISH), which is not installed; they fail until it is` : `${main}: the Hinglish model is not installed (${process.env.DEPLOYMENT === 'dedicated' ? 'sudo deploy/polarein speech-models' : 'scripts/setup-transcription.sh'} adds it)`);
    add('server_bin', 'Speech engine (faster-whisper)', Boolean(serverBin(env)), serverBin(env) ?? 'not found (WHISPER_SERVER_BIN)');
  } else if (!remote) {
    const v = cliFound(env) ? await cliVersion() : '';
    add('cli', 'Whisper program (whisper-cli)', cliFound(env), cliFound(env) ? `${whisperBin(env)}${v ? `, whisper.cpp ${v}` : ''}` : 'not found (WHISPER_BIN)');
    const m = size(env.WHISPER_MODEL);
    add('model', 'Whisper model', Boolean(m), m ? `${env.WHISPER_MODEL!.split('/').pop()}, ${m}` : 'not found (WHISPER_MODEL)');
    const sb = serverBin(env);
    add('server_bin', 'Whisper server program', Boolean(sb), sb ?? 'whisper-server not found (WHISPER_SERVER_BIN); transcription falls back to whisper-cli, which is slow');
  }
  const up = await serverUp();
  if (fw && !remote) add('server', 'Speech engine', true, up ? `running at ${serverUrl(env)}` : 'starts when a meeting is transcribed and stops 2 minutes after');
  else add('server', 'Whisper server (model kept loaded)', up, up ? `running at ${serverUrl(env)}${remote ? ' (remote)' : serverPid() ? `, pid ${serverPid()}` : ''}` : remote ? `${serverUrl(env)} does not answer` : 'not running yet; it starts with the first recording or test');
  const v = size(env.SHERPA_VAD_MODEL);
  add('vad', 'Voice-activity model (Silero)', vadAvailable(env), v ? `${v}` : 'not found (SHERPA_VAD_MODEL); live text is cut every 6 s instead of at pauses');
  const e = size(env.SHERPA_EMBEDDING_MODEL);
  add('embedding', 'Speaker model (3D-Speaker)', embeddingAvailable(env), e ? `${e}` : 'not found (SHERPA_EMBEDDING_MODEL); no live speakers, no voice profiles');
  const sg = size(env.SHERPA_SEGMENTATION_MODEL);
  add('diarization', 'Speaker separation model (pyannote)', diarizationAvailable(env), sg ? `${sg}` : 'not found (SHERPA_SEGMENTATION_MODEL); no speaker clean-up at Stop');
  const own = size(env.SHERPA_DIARIZE_MODEL);
  add('separation', 'Who-spoke model (WeSpeaker)', Boolean(own), own ? `${own}` : 'not found (SHERPA_DIARIZE_MODEL); the older model is used, and it mixes up speakers more often');
  // Essential: a way to run Whisper. The rest degrades.
  const ok = whisperAvailable(env);
  return { ok, checks, hint: checks.every((c) => c.ok || c.id === 'server') ? null : SETUP_HINT };
}

/** Runs the whole path once: starts the server if needed, transcribes 2 s of sound, loads the VAD and speaker models. */
export async function speechTest(): Promise<{ ok: boolean; message: string }> {
  if (!whisperAvailable()) return { ok: false, message: `Not set up: Whisper or its model was not found. ${SETUP_HINT}` };
  const t0 = Date.now();
  try {
    const pcm = Buffer.alloc(64_000);
    for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * 6000), i * 2);
    const up = serverIsRemote() || (await serverUp());
    await ensureServer().catch(() => undefined); // a failed start falls back to whisper-cli inside transcribePcm
    await transcribePcm(pcm, 'en', 0);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    let extra = '';
    try {
      const h = await sherpaHealth();
      extra = `, voice-activity ${h.vad ? 'ready' : 'missing'}, speaker model ${h.embedding ? `ready (${h.dim} numbers)` : 'missing'}, sherpa-onnx ${h.sherpa}`;
    } catch (e) {
      extra = `, but the speaker/voice helper failed: ${(e as Error).message.slice(0, 120)}`;
      return { ok: false, message: `Whisper works (${secs} s)${extra}` };
    }
    return { ok: true, message: `Works: Whisper answered in ${secs} s${up ? '' : ` (it was started just now: ${serverStats.lastStartMs} ms to load the model)`}${extra}.` };
  } catch (e) {
    return { ok: false, message: (e as Error).message.slice(0, 300) };
  }
}


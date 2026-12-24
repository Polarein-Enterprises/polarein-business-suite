// Speech the decoder stepped over (seen with Apex on a real clip: 11 s of dictation came out as "type karen") is
// decoded again on its own. The engine server runs here with a stand-in for faster-whisper.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const python = spawnSync('python3', ['-c', '1']).status === 0;

// The audio is JSON: what is voiced, what the first pass hears, and what a pass over one voiced part hears.
const FAKE: Record<string, string> = {
  '__init__.py': `
import json, threading, time
from dataclasses import dataclass
NOW = {"n": 0, "most": 0}
LOCK = threading.Lock()
@dataclass
class Word:
    start: float; end: float; word: str; probability: float = 0.9
@dataclass
class Segment:
    start: float; end: float; text: str; words: list; avg_logprob: float = -0.3; no_speech_prob: float = 0.0; compression_ratio: float = 1.0
class Info:
    language = "en"; duration = 30.0
def seg(s):
    start, end, text = s[:3]
    w = text.split(); step = (end - start) / len(w)
    return Segment(start, end, " " + text, [Word(start + i * step, start + (i + 1) * step, " " + x) for i, x in enumerate(w)], s[3] if len(s) > 3 else -0.3)
class WhisperModel:
    def __init__(self, *a, **k): pass
    class hf_tokenizer:
        @staticmethod
        def encode(t, **k): return type("E", (), {"ids": t.split()})()
    def transcribe(self, audio, **opts):
        if audio.spec.get("hold"):  # the gate's test: how many decodes ran at once, and one that fails
            with LOCK:
                NOW["n"] += 1; NOW["most"] = max(NOW["most"], NOW["n"])
            time.sleep(audio.spec["hold"])
            with LOCK:
                NOW["n"] -= 1
            if audio.spec.get("fail"): raise RuntimeError("zz broke")
            return iter([seg([0, 1, "most %d" % NOW["most"]])]), Info()
        if opts.get("vad_filter"):
            return (seg(s) for s in audio.spec["first"]), Info()
        assert not opts.get("hotwords"), "the second pass sends no hint"
        return (seg(s) for s in audio.spec["again"].get(str(audio.start // 16000), [])), Info()
`,
  'audio.py': `
import json
class Audio:
    def __init__(self, spec, start=0): self.spec, self.start = spec, start
    def __getitem__(self, s): return Audio(self.spec, s.start)
def decode_audio(f, sampling_rate=16000): return Audio(json.loads(f.read()))
`,
  'vad.py': `
class VadOptions:
    def __init__(self, **k): pass
def get_speech_timestamps(audio, options=None, **k): return [{"start": a * 16000, "end": b * 16000} for a, b in audio.spec["voiced"]]
`,
};

const dir = mkdtempSync(path.join(tmpdir(), 'pbs-engine-'));
const port = 20_000 + Math.floor(Math.random() * 1000);
let engine: ReturnType<typeof spawn>;

before(async () => {
  if (!python) return;
  mkdirSync(path.join(dir, 'faster_whisper'));
  for (const [name, code] of Object.entries(FAKE)) writeFileSync(path.join(dir, 'faster_whisper', name), code);
  engine = spawn('python3', ['-B', path.resolve('docker/stt-faster-whisper/server.py'), '-m', dir, '--port', String(port)], { env: { ...process.env, PYTHONPATH: dir }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the engine did not start');
});
after(() => {
  engine?.kill();
  rmSync(dir, { recursive: true, force: true });
});

async function ask(spec: unknown, at = port) {
  const form = new FormData();
  form.set('file', new Blob([JSON.stringify(spec)]), 'a.wav');
  form.set('hotwords', 'ZZ');
  return (await (await fetch(`http://127.0.0.1:${at}/inference`, { method: 'POST', body: form })).json()) as { segments: { start: number; end: number; text: string }[]; error?: string };
}

async function hear(spec: unknown): Promise<[number, number, string][]> {
  const res = await ask(spec);
  assert.equal(res.error, undefined);
  return res.segments.map((s) => [Math.round(s.start), Math.round(s.end), s.text.trim()]);
}

test('a voiced part with a long unheard stretch is decoded again and replaced', { skip: !python }, async () => {
  const spec = { voiced: [[0, 13], [15, 23]], first: [[11, 12, 'type karen'], [15, 23, 'the second part was heard in full']], again: { '0': [[0, 12, 'open the file and type the two commands then press enter']] } };
  assert.deepEqual(await hear(spec), [[0, 12, 'open the file and type the two commands then press enter'], [15, 23, 'the second part was heard in full']]);
});

test('the first pass stays when the second says no more, or is unsure of it', { skip: !python }, async () => {
  const first = [[11, 12, 'type karen']];
  assert.deepEqual(await hear({ voiced: [[0, 13]], first, again: { '0': [[0, 2, 'type karen now']] } }), [[11, 12, 'type karen']]);
  assert.deepEqual(await hear({ voiced: [[0, 13]], first, again: { '0': [[0, 12, 'many many words that nobody said at all', -1.4]] } }), [[11, 12, 'type karen']]);
});

test('speech nothing was written for at all is decoded again', { skip: !python }, async () => {
  assert.deepEqual(await hear({ voiced: [[5, 13]], first: [], again: { '5': [[0, 7, 'we ship on Friday']] } }), [[5, 12, 'we ship on Friday']]);
});

// Seen after a pause in a recording: one line ran across it, and "which" was "heard" for 11 s of speech.
test('speech hidden in one stretched word, in a line that runs across a pause, is decoded again', { skip: !python }, async () => {
  const spec = { voiced: [[0, 11], [16, 30]], first: [[1, 8, 'the ice cap is the heart of it'], [9, 27, 'in which']], again: { '16': [[0, 13, 'which you can see on the next slide in red']] } };
  assert.deepEqual(await hear(spec), [[1, 8, 'the ice cap is the heart of it'], [9, 18, 'in'], [16, 29, 'which you can see on the next slide in red']]);
  // Nothing better there: the line stays whole.
  assert.deepEqual(await hear({ ...spec, again: {} }), [[1, 8, 'the ice cap is the heart of it'], [9, 27, 'in which']]);
});

// The engine reads its hint back where nobody said it (Apex wrote "ZZ, Z," at the end of speech, ZZ from the title).
// A line of nothing but hint words stands only if the engine hears it without the hint too.
test('a line of hint words alone goes when the engine hears nothing there without the hint', { skip: !python }, async () => {
  const first = [[2, 8, 'we ship on Friday'], [20, 21, 'ZZ, Z,']];
  assert.deepEqual(await hear({ voiced: [], first, again: {} }), [[2, 8, 'we ship on Friday']]);
  assert.deepEqual(await hear({ voiced: [], first, again: { '19': [[0, 1, 'a guess it is unsure of', -1.3]] } }), [[2, 8, 'we ship on Friday']]);
});

test('a hint word that was spoken stays, and other words said there are kept', { skip: !python }, async () => {
  const first = [[20, 21, 'ZZ.']];
  assert.deepEqual(await hear({ voiced: [], first, again: { '19': [[0, 1, 'Zz']] } }), [[20, 21, 'ZZ.']]);
  assert.deepEqual(await hear({ voiced: [], first, again: { '19': [[0, 1, 'okay, bye']] } }), [[20, 21, 'okay, bye']]);
});

test('a line with other words beside a hint word is left as it is', { skip: !python }, async () => {
  assert.deepEqual(await hear({ voiced: [], first: [[2, 8, 'ZZ ships on Friday']], again: {} }), [[2, 8, 'ZZ ships on Friday']]);
});

// --workers: that many decodes at once and no more; a decode that fails gives its place back.
test('the gate: one decode at a time by default, --workers 2 lets two in, a failed one frees its place', { skip: !python }, async () => {
  const most = async (at: number) => {
    const all = await Promise.all([1, 2, 3, 4, 5].map((i) => ask({ voiced: [], hold: 0.2, fail: i === 2 }, at)));
    assert.equal(all.filter((r) => r.error).length, 1);
    assert.match(all[1].error!, /zz broke/);
    return Math.max(...all.filter((r) => !r.error).map((r) => Number(r.segments[0].text.trim().split(' ')[1])));
  };
  assert.equal(await most(port), 1);
  const two = spawn('python3', ['-B', path.resolve('docker/stt-faster-whisper/server.py'), '-m', dir, '--port', String(port + 1), '-t', '4', '--workers', '2'], { env: { ...process.env, PYTHONPATH: dir }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port + 1}/`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await most(port + 1), 2);
    assert.equal((await ask({ voiced: [], hold: 0.01 }, port + 1)).error, undefined, 'it still answers');
  } finally {
    two.kill();
  }
});

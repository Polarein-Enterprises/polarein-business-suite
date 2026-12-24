// The engine loads its model before it answers, which takes a minute or more on a slow or busy server: PBS waits for it.
// The test takes about 70 s, as long as the slow start it stands in for.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ensureServer, serverPid, serverStats, serverTranscribe, stopServer } from './whisper-server';

test('a model that takes over a minute to load is waited for', { timeout: 150_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-slow-'));
  const bin = path.join(dir, 'slow-engine');
  writeFileSync(bin, `#!${process.execPath}\nconst port = Number(process.argv[process.argv.indexOf('--port') + 1]);\nsetTimeout(() => require('http').createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1'), 66000);\n`);
  chmodSync(bin, 0o755);
  try {
    await ensureServer({ ...process.env, WHISPER_SERVER_URL: '', WHISPER_SERVER_BIN: bin, WHISPER_MODEL: bin, WHISPER_SERVER_PORT: String(20_000 + Math.floor(Math.random() * 1000)) });
    assert.ok(true);
  } finally {
    stopServer();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Several requests share one server. Stopping one job ends the server under the others: they start it again and are
// sent once more, and the server they started is still ours to stop afterwards.
test('faster-whisper is started with --workers; a job stopped beside another costs the other nothing', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-shared-'));
  const bin = path.join(dir, 'engine');
  const argv = path.join(dir, 'argv.json');
  writeFileSync(bin, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv.slice(2)));\nconst port = Number(process.argv[process.argv.indexOf('--port') + 1]);\nrequire('http').createServer((q, r) => (q.resume(), q.on('end', () => setTimeout(() => r.end(JSON.stringify({ language: 'en', segments: [{ start: 0, end: 1, text: ' heard' }] })), q.method === 'POST' ? 600 : 0)))).listen(port, '127.0.0.1');\n`);
  chmodSync(bin, 0o755);
  const env = { WHISPER_ENGINE: 'faster-whisper', WHISPER_SERVER_URL: '', WHISPER_SERVER_BIN: bin, WHISPER_MODEL: bin, WHISPER_PARALLEL: '3', WHISPER_IDLE_MS: '0', WHISPER_SERVER_PORT: String(21_000 + Math.floor(Math.random() * 1000)), PBS_MEMORY_LIMIT_FILE: path.join(dir, 'none') };
  Object.assign(process.env, env);
  try {
    const starts = serverStats.starts;
    const stop = new AbortController();
    const wav = Buffer.alloc(32_044);
    const stopped = serverTranscribe(wav, 'en', 0, [], stop.signal);
    const others = [serverTranscribe(wav, 'en', 1000), serverTranscribe(wav, 'en', 2000)];
    // macOS checks a new program at its first start, which can take half a second.
    while (!existsSync(argv) || !readFileSync(argv, 'utf8')) await new Promise((r) => setTimeout(r, 20));
    const args: string[] = JSON.parse(readFileSync(argv, 'utf8'));
    assert.deepEqual(args.slice(args.indexOf('--workers')), ['--workers', '3']);
    const first = serverPid();
    assert.ok(first);
    stop.abort();
    await assert.rejects(stopped, /stopped/);
    assert.deepEqual((await Promise.all(others)).map((s) => [s[0].startMs, s[0].text]), [[1000, 'heard'], [2000, 'heard']]);
    assert.equal(serverStats.starts, starts + 2, 'one start, and one more after the stop');
    const second = serverPid();
    assert.ok(second && second !== first, 'the server the others started is known, so it can be stopped');
    stopServer();
    await new Promise((r) => setTimeout(r, 500));
    assert.throws(() => process.kill(second, 0), 'it is gone');
    assert.throws(() => process.kill(first, 0));
  } finally {
    stopServer();
    for (const k of Object.keys(env)) delete process.env[k];
    rmSync(dir, { recursive: true, force: true });
  }
});

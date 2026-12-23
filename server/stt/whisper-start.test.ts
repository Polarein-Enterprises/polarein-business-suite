// The engine loads its model before it answers, which takes a minute or more on a slow or busy server: PBS waits for it.
// The test takes about 70 s, as long as the slow start it stands in for.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ensureServer, stopServer } from './whisper-server';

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

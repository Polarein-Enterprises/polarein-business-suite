// 7.9 C9: a hung ffmpeg ends at its time limit, or when its job is cancelled.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createWhisper } from './whisper';

test('a hung ffmpeg fails the job', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-hang-'));
  const bin = path.join(dir, 'ffmpeg');
  writeFileSync(bin, '#!/bin/sh\nexec sleep 30\n');
  chmodSync(bin, 0o755);
  Object.assign(process.env, { FFMPEG_PATH: bin, PBS_FFMPEG_TIMEOUT_MS: '500' });
  try {
    const p = createWhisper();
    const { jobId } = await p.transcribeFile({ filePath: bin, language: 'en', diarize: false });
    let r = await p.getFileResult(jobId);
    for (const end = Date.now() + 8000; r.state === 'pending'; r = await p.getFileResult(jobId)) {
      assert.ok(Date.now() < end, 'still waiting for ffmpeg');
      await new Promise((ok) => setTimeout(ok, 100));
    }
    assert.ok(r.state === 'failed' && r.error.code === 'timeout' && r.error.retryable);
  } finally {
    delete process.env.FFMPEG_PATH;
    delete process.env.PBS_FFMPEG_TIMEOUT_MS;
    rmSync(dir, { recursive: true, force: true });
  }
});

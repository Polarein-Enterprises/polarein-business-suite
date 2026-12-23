import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ensureServer, memoryLimit } from "./whisper-server";

test("a container too small for the speech engine says so instead of starting it", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "mem-")), "memory.max");
  writeFileSync(file, "max\n");
  assert.equal(memoryLimit(file), Infinity);
  writeFileSync(file, `${1536 * 1024 ** 2}\n`);
  assert.equal(memoryLimit(file), 1536 * 1024 ** 2);
  process.env.PBS_MEMORY_LIMIT_FILE = file;
  await assert.rejects(ensureServer({ WHISPER_SERVER_URL: "", WHISPER_SERVER_BIN: process.execPath, WHISPER_MODEL: "/x", WHISPER_SERVER_PORT: "59999" } as unknown as NodeJS.ProcessEnv), { code: "not_enough_memory", retryable: false });
});

/*
 * A client (guest) can't make anything, so /new and /capture send them Home instead of offering buttons that all fail.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/guest-pages.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { as, makeWorld } from "./search/test-world";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("guests typing /new or /capture are sent Home", { skip: !process.env.DATABASE_URL }, async () => {
  const w = await makeWorld();
  try {
    as(w.guest);
    for (const path of ["new", "capture"]) {
      const Page = req(`${process.cwd()}/src/app/(app)/${path}/page.tsx`).default as () => Promise<unknown>;
      await assert.rejects(Page, (e: { digest?: string }) => /^NEXT_REDIRECT;replace;\/;/.test(e.digest ?? ""), path);
    }
  } finally {
    await w.cleanup();
  }
});

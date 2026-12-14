import assert from "node:assert/strict";
import { test } from "node:test";
import { clearAllOfflineDocs, clearOfflineDoc, offlineDocName, shouldClearOfflineOnAuthError } from "./offline-cleanup";

test("offlineDocName formats pbs-page keys and cleanup is a no-op outside browser", async () => {
  assert.equal(offlineDocName("abc"), "pbs-page:abc");
  await clearOfflineDoc("abc");
  await clearAllOfflineDocs();
});

test("shouldClearOfflineOnAuthError clears only when online and confirmed rejected, never when offline", () => {
  assert.equal(shouldClearOfflineOnAuthError({ online: true, tokenRejected: true }), true);
  assert.equal(shouldClearOfflineOnAuthError({ online: false, tokenRejected: true }), false);
  assert.equal(shouldClearOfflineOnAuthError({ online: true, tokenRejected: false }), false);
  assert.equal(shouldClearOfflineOnAuthError({ online: false, tokenRejected: false }), false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { PLATFORM_IDS } from "../../lib/integrations";
import { MEETING_DEFAULTS } from "../../lib/meetings/settings";
import { LOGOS } from "./serviceLogos";
import { SERVICE_FOR } from "./ServiceLogo";

test("service logos: Meet is the default and every platform has a logo", () => {
  assert.equal(MEETING_DEFAULTS.defaultPlatform, "google_meet");
  for (const p of PLATFORM_IDS) assert.ok(SERVICE_FOR[p], p);
  for (const id of Object.values(SERVICE_FOR)) assert.ok(id === "link" || id === "phone" || LOGOS[id], id);
});

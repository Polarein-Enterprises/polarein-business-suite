import assert from "node:assert/strict";
import { test } from "node:test";
import { open } from "../server/secret-box";
import { platformEmailConfig } from "./platform-mail";

const APP_SECRET = "a".repeat(40);

test("platform mailer: off without host and from; sealed password, port and TLS defaults", () => {
  assert.equal(platformEmailConfig({}), null);
  assert.equal(platformEmailConfig({ PBS_SMTP_HOST: "smtp.example.com" }), null);
  assert.equal(platformEmailConfig({ PBS_SMTP_HOST: "smtp.example.com", PBS_SMTP_FROM: "pbs@example.com", PBS_SMTP_PORT: "99999" }), null);
  const c = platformEmailConfig({ PBS_SMTP_HOST: "smtp.example.com", PBS_SMTP_FROM: "pbs@example.com", PBS_SMTP_USER: "u", PBS_SMTP_PASSWORD: "pw", APP_SECRET });
  assert.equal(c?.mode, "smtp");
  assert.deepEqual([c?.smtp?.host, c?.smtp?.port, c?.smtp?.secure, c?.smtp?.user, c?.smtp?.fromAddress], ["smtp.example.com", 587, false, "u", "pbs@example.com"]);
  assert.notEqual(c?.smtp?.pass, "pw");
  assert.equal(open(c!.smtp!.pass!, APP_SECRET), "pw");
  assert.equal(platformEmailConfig({ PBS_SMTP_HOST: "h", PBS_SMTP_FROM: "a@b.c", PBS_SMTP_PORT: "465" })?.smtp?.secure, true);
  assert.equal(platformEmailConfig({ PBS_SMTP_HOST: "h", PBS_SMTP_FROM: "a@b.c", PBS_SMTP_PORT: "465", PBS_SMTP_SECURE: "0" })?.smtp?.secure, false);
});

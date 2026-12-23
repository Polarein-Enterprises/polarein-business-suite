/*
 * 7.9 AU-10, AU-11: works the incoming calls and WhatsApp messages stored by the web app, every 5 s, inside the collab process
 * (src/server/connectors/inbox-run.ts). One collab process: what a killed one left on disk is cleared at start.
 */
const EVERY_MS = 5_000;

export async function startConnectorInbox() {
  const run = await import("../src/server/connectors/inbox-run");
  const { forgetOld } = await import("../src/server/connectors/inbox");
  const uploads = await import("../src/server/meetings/service");
  await run.clearIncoming();
  let looking = false;
  setInterval(() => {
    if (looking) return;
    looking = true;
    void run.tick(uploads).catch((e) => console.error("[connector-inbox]", (e as Error).name)).finally(() => (looking = false));
  }, EVERY_MS).unref();
  setInterval(() => void forgetOld().catch((e) => console.error("[connector-inbox]", (e as Error).name)), 3_600_000).unref();
}

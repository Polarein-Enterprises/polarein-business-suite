/*
 * A collab process that dies between a recording's download and its upload (run by connectors-phone.db.test.ts, never on its
 * own). It works the connector inbox as the real loop does, with no test stubs, and kills itself at the first upload piece.
 */
import { outbound } from "../connectors/inbound";
import { runDue } from "../connectors/inbox-run";
import * as uploads from "../meetings/service";

const port = process.env.ZZ_FAKE_PORT!;
Object.assign(outbound, {
  transport: "http",
  resolve: async () => ["127.0.0.1"],
  isPublic: () => true,
  checkUrl: (raw: string) => {
    const url = new URL(raw);
    url.port = port;
    return { ok: true, url, hostname: url.hostname };
  },
});
void runDue({ ...uploads, uploadRecordingChunk: async () => (process.kill(process.pid, "SIGKILL"), new Promise<never>(() => {})) });

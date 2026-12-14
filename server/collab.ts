/*
 * Co-editing server (Hocuspocus). Each page body is one Yjs document named by its page id and
 * stored in page_docs (v2 spec: Yjs is the source of truth from day one, DR-3).
 * ponytail: listens on 127.0.0.1 with no auth, because sign-in (7.6) isn't built. Before this is
 * reachable by anyone else: verify a session token in onAuthenticate and run requirePage on it.
 */
import { Server } from "@hocuspocus/server";
import postgres from "postgres";
import * as Y from "yjs";

const sql = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 5 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const server = new Server({
  address: "127.0.0.1",
  port: Number(process.env.COLLAB_PORT ?? 1234),
  debounce: 2000,
  maxDebounce: 10000,
  quiet: true,
  async onAuthenticate({ documentName }) {
    if (!UUID.test(documentName)) throw new Error("Unknown page");
    const [page] = await sql`select deleted_at from pages where id = ${documentName}`;
    if (!page) throw new Error("Unknown page");
    if (page.deleted_at) throw new Error("Page is in Trash");
  },
  async onLoadDocument({ documentName, document }) {
    const [row] = await sql`select state from page_docs where page_id = ${documentName}`;
    if (row) Y.applyUpdate(document, new Uint8Array(row.state));
    return document;
  },
  async onStoreDocument({ documentName, document }) {
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    await sql`
      insert into page_docs (page_id, state, updated_at) values (${documentName}, ${state}, now())
      on conflict (page_id) do update set state = excluded.state, updated_at = now()`;
    await sql`update pages set last_edited_at = now(), updated_at = now() where id = ${documentName}`;
  },
});

await server.listen();
console.log(`collab listening on ws://127.0.0.1:${server.address.port}`);

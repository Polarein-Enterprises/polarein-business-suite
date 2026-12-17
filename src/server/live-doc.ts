import "server-only";
/*
 * Changes a page body the way an editor would: join the page's live Yjs document on the collab server as
 * one more client, change it in one transaction, and wait until the server has it. Everyone with the page
 * open gets the change and converges; page_docs is written by server/collab.ts as for any edit, never here.
 * Used by history restore (WS-10).
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { serviceToken } from "@/lib/collab-token";
import { AppError } from "./pages";

const URL = process.env.COLLAB_INTERNAL_URL ?? process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234";
export const FRAGMENT = "document-store";

/** fn gets the synced live doc; whatever it returns comes back once the server has the change. */
export async function changeLiveDoc<T>(pageId: string, userName: string, fn: (doc: Y.Doc) => T, timeoutMs = 15_000): Promise<T> {
  const doc = new Y.Doc();
  // A service token: callers check the person's access (requirePage) before changing the doc.
  const provider = new HocuspocusProvider({ url: URL, name: pageId, document: doc, token: serviceToken(pageId, "live-doc") });
  // Named in awareness, so collab.ts records this person as the editor of the change.
  provider.setAwarenessField("user", { name: userName, color: "#b4b4b4" });
  const until = (ok: () => boolean, event: "synced" | "unsyncedChanges") =>
    new Promise<void>((resolve, reject) => {
      if (ok()) return resolve();
      const timer = setTimeout(() => reject(new AppError("CONFLICT", "Couldn't reach the co-editing server. Try again in a moment.")), timeoutMs);
      const check = () => {
        if (!ok()) return;
        clearTimeout(timer);
        provider.off(event, check);
        resolve();
      };
      provider.on(event, check);
    });
  try {
    await until(() => provider.isSynced, "synced");
    let out!: T;
    doc.transact(() => {
      out = fn(doc);
    });
    await until(() => !provider.hasUnsyncedChanges, "unsyncedChanges");
    return out;
  } finally {
    provider.destroy();
    doc.destroy();
  }
}

/** Replaces the body with an older state, as one new change on top of the current one. */
export function replaceBody(doc: Y.Doc, state: Uint8Array) {
  const old = new Y.Doc();
  Y.applyUpdate(old, state);
  const body = doc.getXmlFragment(FRAGMENT);
  if (body.length) body.delete(0, body.length);
  body.insert(0, old.getXmlFragment(FRAGMENT).toArray().map((n) => n.clone() as Y.XmlElement | Y.XmlText));
  old.destroy();
}

import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { remapDocRefs } from "./doc-refs";

test("M3: a duplicated body points its linked views, inline tables, synced blocks and component configs at the copies", () => {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  doc.getXmlFragment("document-store").insert(0, [group]);
  const block = (type: string, attrs: Record<string, string>) => {
    const outer = new Y.XmlElement("blockContainer");
    const inner = new Y.XmlElement(type);
    group.push([outer]);
    outer.push([inner]);
    for (const [k, v] of Object.entries(attrs)) inner.setAttribute(k, v);
    return inner;
  };
  block("linkedView", { viewId: "v1", databaseId: "ext" });
  block("inlineTable", { viewId: "v2", databaseId: "t1" });
  block("synced", { syncedId: "s1" });
  block("component", { kind: "table", config: JSON.stringify({ viewId: "v3", tableId: "t1", limit: 5 }) });
  const map = new Map([["v1", "V1"], ["v2", "V2"], ["v3", "V3"], ["t1", "T1"], ["s1", "S1"]]);
  const out = new Y.Doc();
  Y.applyUpdate(out, remapDocRefs(Y.encodeStateAsUpdate(doc), map));
  const els = [...out.getXmlFragment("document-store").createTreeWalker((n) => n instanceof Y.XmlElement && n.nodeName !== "blockGroup" && n.nodeName !== "blockContainer")] as Y.XmlElement[];
  assert.deepEqual(els.map((e) => e.getAttributes()), [
    { viewId: "V1", databaseId: "ext" },
    { viewId: "V2", databaseId: "T1" },
    { syncedId: "S1" },
    { kind: "table", config: JSON.stringify({ viewId: "V3", tableId: "T1", limit: 5 }) },
  ]);
  const same = Y.encodeStateAsUpdate(doc);
  assert.equal(remapDocRefs(same, new Map([["zz", "yy"]])), same, "nothing to remap: the state is returned untouched");
});

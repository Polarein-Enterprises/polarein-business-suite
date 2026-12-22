/*
 * 7.6 AC-11 / AC-14: the client's derived document holds no internal thread, and what a client receives over the wire contains
 * none of its text. Plain Yjs, no database.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { clientDocName, deriveClientState, needsOf, NOT_SHARED, parseClientDocName } from "./client-doc";
import { commentVisibilityFilter } from "./threads";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [MEMBER, CA, CB] = [U(1), U(2), U(3)];
const OPEN = U(10);
const SECRET = U(11);
const PAGE = U(20);

function addThread(doc: Y.Doc, id: string, o: { client?: boolean; comments: [string, string][] }) {
  const t = new Y.Map<unknown>();
  doc.getMap("threads").set(id, t);
  t.set("id", id);
  t.set("metadata", o.client ? { client: true } : {});
  const arr = new Y.Array<Y.Map<unknown>>();
  t.set("comments", arr);
  for (const [userId, text] of o.comments) {
    const c = new Y.Map<unknown>();
    arr.push([c]);
    c.set("userId", userId);
    c.set("body", [{ type: "paragraph", content: [{ type: "text", text }] }]);
  }
}

function page() {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment("document-store");
  const p = new Y.XmlElement("paragraph");
  frag.insert(0, [p]);
  const t = new Y.XmlText();
  p.insert(0, [t]);
  t.insert(0, "visible body", {});
  t.insert(0, "marked ", { comment: { threadId: "internal", orphan: false } });
  const chip = new Y.XmlElement("mention");
  chip.setAttribute("kind", "page");
  chip.setAttribute("id", SECRET);
  chip.setAttribute("label", "Secret salary page");
  const ok = new Y.XmlElement("mention");
  ok.setAttribute("kind", "page");
  ok.setAttribute("id", OPEN);
  ok.setAttribute("label", "Shared page");
  const link = new Y.XmlElement("linkToPage");
  link.setAttribute("pageId", SECRET);
  link.setAttribute("title", "Secret salary page");
  p.insert(1, [chip, ok]);
  frag.insert(1, [link]);
  addThread(doc, "internal", { comments: [[MEMBER, "INTERNAL-TEXT-1"]] });
  addThread(doc, "shown", { client: true, comments: [[MEMBER, "shown by member"], [CA, "A says hi"], [CB, "B-PRIVATE-REPLY"]] });
  addThread(doc, "a-thread", { client: true, comments: [[CA, "A started this"]] });
  addThread(doc, "b-thread", { client: true, comments: [[CB, "B-STARTED-THIS"]] });
  doc.getMap("pbs").set("title", "A page");
  return doc;
}

const input = (viewerId: string) => ({ viewerId, clientIds: new Set([CA, CB]), openPages: new Set([OPEN]) });
const open = (state: Uint8Array) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, state);
  return d;
};
const has = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text));

test("no internal thread, no other client's words, anywhere in the update a client receives", () => {
  const original = Y.encodeStateAsUpdate(page());
  assert.ok(has(original, "INTERNAL-TEXT-1"), "sanity: the member document holds it");
  const mine = deriveClientState(original, input(CA));
  for (const secret of ["INTERNAL-TEXT-1", "B-PRIVATE-REPLY", "B-STARTED-THIS", "Secret salary page"]) assert.equal(has(mine, secret), false, `the wire update must not hold "${secret}"`);
  const d = open(mine);
  assert.deepEqual([...d.getMap("threads").keys()].sort(), ["a-thread", "shown"]);
  const shown = d.getMap("threads").get("shown") as Y.Map<unknown>;
  assert.deepEqual((shown.get("comments") as Y.Array<Y.Map<unknown>>).toArray().map((c) => c.get("userId")), [MEMBER, CA]);
  assert.equal(d.getMap("pbs").get("title"), "A page");
});

test("two clients on one page never read each other", () => {
  const original = Y.encodeStateAsUpdate(page());
  const a = open(deriveClientState(original, input(CA)));
  const b = open(deriveClientState(original, input(CB)));
  assert.deepEqual([...b.getMap("threads").keys()].sort(), ["b-thread", "shown"]);
  assert.equal(has(Y.encodeStateAsUpdate(b), "A says hi"), false);
  assert.equal(has(Y.encodeStateAsUpdate(b), "A started this"), false);
  assert.equal(has(Y.encodeStateAsUpdate(a), "B-PRIVATE-REPLY"), false);
});

test("the hidden thread's highlight is gone and links to unshared pages read 'Not shared with you'", () => {
  const d = open(deriveClientState(Y.encodeStateAsUpdate(page()), input(CA)));
  const frag = d.getXmlFragment("document-store");
  const text = (frag.get(0) as Y.XmlElement).get(0) as Y.XmlText;
  assert.equal(text.toDelta().some((op: { attributes?: Record<string, unknown> }) => op.attributes && "comment" in op.attributes && op.attributes.comment), false);
  assert.equal(text.toString().includes("visible body"), true);
  const [chip, ok] = [(frag.get(0) as Y.XmlElement).get(1) as Y.XmlElement, (frag.get(0) as Y.XmlElement).get(2) as Y.XmlElement];
  assert.deepEqual([chip.getAttribute("label"), chip.getAttribute("id")], [NOT_SHARED, ""]);
  assert.deepEqual([ok.getAttribute("label"), ok.getAttribute("id")], ["Shared page", OPEN]);
  const link = frag.get(1) as Y.XmlElement;
  assert.deepEqual([link.getAttribute("title"), link.getAttribute("pageId")], [NOT_SHARED, ""]);
});

test("a copy built later merges into an earlier copy without duplicating the page", () => {
  const src = page();
  const first = deriveClientState(Y.encodeStateAsUpdate(src), input(CA));
  const browser = open(first);
  src.getXmlFragment("document-store").insert(2, [new Y.XmlElement("paragraph")]);
  Y.applyUpdate(browser, deriveClientState(Y.encodeStateAsUpdate(src), input(CA)));
  assert.equal(browser.getXmlFragment("document-store").length, 3);
});

test("an empty or missing state derives an empty document; unknown roots stay out", () => {
  assert.equal(open(deriveClientState(null, input(CA))).getXmlFragment("document-store").length, 0);
  const src = page();
  src.getMap("mystery").set("x", "ROOT-SECRET");
  assert.equal(has(deriveClientState(Y.encodeStateAsUpdate(src), input(CA)), "ROOT-SECRET"), false);
});

test("needsOf lists page references and comment authors; names round-trip", () => {
  const n = needsOf(Y.encodeStateAsUpdate(page()));
  assert.deepEqual([...n.pageRefs].sort(), [OPEN, SECRET].sort());
  assert.ok(n.authors.has(CB) && n.authors.has(MEMBER));
  assert.deepEqual(parseClientDocName(clientDocName(PAGE, CA)), { pageId: PAGE, userId: CA });
  assert.equal(parseClientDocName(PAGE), null);
  assert.equal(parseClientDocName(`${PAGE}:c:nope`), null);
});

test("commentVisibilityFilter: members read everything, a client only what the rule allows", () => {
  const t = (client: boolean, ...users: string[]) => ({ metadata: client ? { client: true } : {}, comments: users.map((userId) => ({ userId })) });
  const all = [t(false, MEMBER), t(true, MEMBER, CA, CB), t(true, CB), t(true, CA)];
  const clients = new Set([CA, CB]);
  assert.equal(commentVisibilityFilter(all, { id: MEMBER, isClient: false }, clients).length, 4);
  const a = commentVisibilityFilter(all, { id: CA, isClient: true }, clients);
  assert.deepEqual(a.map((x) => x.comments.map((c) => c.userId)), [[MEMBER, CA], [CA]]);
});

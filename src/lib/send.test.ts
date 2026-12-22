import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { blockLines, bodyBlocks, composeLinks, escapeHtml, grantFor, isEmail, parseRecipients, rateLimit, renderEmail, SEND_ACCESS, splitAddresses } from "./send";
import { open, seal } from "../server/secret-box";

const people = [
  { id: "u1", name: "Ann Lee", email: "ann@polarein.com" },
  { id: "u2", name: "Bo Ray", email: "bo@polarein.com" },
];

test("recipients: members by id or by their email, outsiders by email, duplicates collapse, junk is invalid", () => {
  const r = parseRecipients(["user:u1", "ANN@polarein.com", "x@client.co", "X@Client.co", "not-an-email", "user:nobody", "bo@polarein.com"], people);
  assert.deepEqual(r.recipients, [
    { kind: "member", id: "u1", name: "Ann Lee", email: "ann@polarein.com" },
    { kind: "outsider", email: "x@client.co" },
    { kind: "member", id: "u2", name: "Bo Ray", email: "bo@polarein.com" },
  ]);
  assert.deepEqual(r.invalid, ["not-an-email", "user:nobody"]);
});

test("email validation and pasted address lists", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.com", "o'neil@x.io"]) assert.ok(isEmail(ok), ok);
  for (const bad of ["a@b", "a b@c.com", "@c.com", "a@-c.com", "a@c..com", "a@c.com\r\nBcc: x@y.com", `${"a".repeat(250)}@c.com`]) assert.ok(!isEmail(bad), bad);
  assert.deepEqual(splitAddresses("Ann <ann@x.com>, b@y.com; c@z.com\nd@w.com e@v.com"), ["ann@x.com", "b@y.com", "c@z.com", "d@w.com", "e@v.com"]);
});

test("access: members get a share at the level; outsiders a public link, never edit; 'just a link' grants nothing", () => {
  assert.deepEqual(grantFor("member", "view"), { share: "view", link: null });
  assert.deepEqual(grantFor("member", "comment"), { share: "comment", link: null });
  assert.deepEqual(grantFor("member", "edit"), { share: "edit", link: null });
  assert.deepEqual(grantFor("outsider", "view"), { share: null, link: "view" });
  assert.deepEqual(grantFor("outsider", "comment"), { share: null, link: "comment" });
  assert.deepEqual(grantFor("outsider", "edit"), { share: null, link: "comment" });
  for (const a of SEND_ACCESS) {
    const g = grantFor("outsider", a);
    assert.equal(g.share, null, `outsiders never get a page share (${a})`);
    assert.notEqual(g.link as string | null, "edit");
  }
  assert.deepEqual(grantFor("member", "link"), { share: null, link: null });
  assert.deepEqual(grantFor("outsider", "link"), { share: null, link: null });
});

test("email HTML escapes every piece of user content", () => {
  const evil = `<script>alert("x")</script> & 'quotes'`;
  const { html, text } = renderEmail({
    senderName: `Eve <img src=x onerror=1>`,
    workspaceName: "Polarein & Co",
    subject: `Hi\r\nBcc: victim@x.com ${evil}`,
    message: `Line one\n${evil}`,
    itemLabel: `‘${evil}’`,
    url: "https://pbs.example/p/1#b",
    accessLine: "You can view it.",
    snapshot: { kind: "lines", lines: [evil] },
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;"));
  assert.ok(html.includes("Polarein &amp; Co"));
  assert.ok(html.includes("Line one<br>"));
  assert.ok(text.includes(evil), "the plain-text part keeps the text as typed");
  const table = renderEmail({ senderName: "A", workspaceName: "", subject: "s", message: "", itemLabel: "a row", url: "javascript:alert(1)", accessLine: "", snapshot: { kind: "table", rows: [["<b>Status</b>", "Done & dusted"]] } });
  assert.ok(table.html.includes("&lt;b&gt;Status&lt;/b&gt;") && table.html.includes("Done &amp; dusted"));
  assert.ok(!table.html.includes("javascript:"), "only http(s) links");
  assert.equal(escapeHtml(`"'<>&`), "&quot;&#39;&lt;&gt;&amp;");
});

test("mail-app links: same subject and body, encoded; CRLF line breaks in mailto", () => {
  const { mailto, gmail } = composeLinks({ to: ["ann@x.com", "b+tag@y.co", "bad"], subject: "Aman shared ‘Q1 & Q2’", body: "Hi,\nsee this: https://pbs/p/1?a=1&b=2#blk" });
  assert.equal(mailto, "mailto:ann@x.com,b%2Btag@y.co?subject=Aman%20shared%20%E2%80%98Q1%20%26%20Q2%E2%80%99&body=Hi%2C%0D%0Asee%20this%3A%20https%3A%2F%2Fpbs%2Fp%2F1%3Fa%3D1%26b%3D2%23blk");
  const g = new URL(gmail);
  assert.equal(g.origin + g.pathname, "https://mail.google.com/mail/");
  assert.equal(g.searchParams.get("view"), "cm");
  assert.equal(g.searchParams.get("to"), "ann@x.com,b+tag@y.co", "+ is sent as %2B so it isn't read as a space");
  assert.equal(g.searchParams.get("su"), "Aman shared ‘Q1 & Q2’");
  assert.equal(g.searchParams.get("body"), "Hi,\nsee this: https://pbs/p/1?a=1&b=2#blk");
});

test("rate limit: 30 emails per person per hour", () => {
  assert.deepEqual(rateLimit(0, 20), { ok: true, left: 30 });
  assert.deepEqual(rateLimit(25, 5), { ok: true, left: 5 });
  assert.deepEqual(rateLimit(25, 6), { ok: false, left: 5 });
  assert.deepEqual(rateLimit(40, 1), { ok: false, left: 0 });
  assert.equal(rateLimit(29, 1).ok, true);
});

test("snapshots read block text from the Yjs body, nested blocks included", () => {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment("document-store");
  const container = (id: string, type: string, text: string, kids: Y.XmlElement[] = []) => {
    const c = new Y.XmlElement("blockcontainer");
    c.setAttribute("id", id);
    const el = new Y.XmlElement(type);
    const t = new Y.XmlText();
    t.insert(0, text);
    el.insert(0, [t]);
    c.insert(0, [el]);
    if (kids.length) {
      const g = new Y.XmlElement("blockgroup");
      g.insert(0, kids);
      c.insert(1, [g]);
    }
    return c;
  };
  const group = new Y.XmlElement("blockgroup");
  group.insert(0, [container("a", "heading", "Plan"), container("b", "bulletListItem", "Ship it", [container("c", "paragraph", "by Friday")]), container("d", "paragraph", "Other")]);
  frag.insert(0, [group]);
  const blocks = bodyBlocks(doc);
  assert.deepEqual(blocks.map((b) => [b.id, b.text, b.depth]), [["a", "Plan", 0], ["b", "Ship it", 0], ["c", "by Friday", 1], ["d", "Other", 0]]);
  assert.deepEqual(blockLines(blocks, "b"), ["Ship it", "by Friday"]);
  assert.deepEqual(blockLines(blocks, "missing"), []);
});

test("secret box: AES-256-GCM round trip; wrong key or tampering fails", () => {
  const key = "k".repeat(64);
  const s = seal("smtp pässword", key);
  assert.match(s, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.notEqual(seal("smtp pässword", key), s, "fresh IV each time");
  assert.equal(open(s, key), "smtp pässword");
  assert.throws(() => open(s, "z".repeat(64)));
  assert.throws(() => open(s.slice(0, -2) + (s.endsWith("AA") ? "BB" : "AA"), key));
  assert.throws(() => seal("x", "short"));
  assert.throws(() => seal("x", "change-me-run-openssl-rand-hex-32"));
  const [v, iv, tag, body] = s.split(".");
  assert.throws(() => open([v, iv, tag.slice(0, 8), body].join("."), key), /Not a sealed value/);
  assert.throws(() => open([v, iv.slice(0, 8), tag, body].join("."), key), /Not a sealed value/);
});

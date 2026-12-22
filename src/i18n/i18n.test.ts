import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { addLanguage } from "../../scripts/i18n-add";
import { check, englishForms, parseMessage } from "../../scripts/i18n-check";
import { pickLocale } from "./config";
import { listLanguages, loadMessages, pseudo, translator } from "./translator";

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const META = { name: "X", nativeName: "X", dir: "ltr" };
/** A throw-away project: {path: JSON value or source text}. */
function project(files: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "pbs-i18n-"));
  roots.push(root);
  for (const [path, value] of Object.entries({ "messages/en/_meta.json": META, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value));
  }
  return root;
}
const messages = (root: string) => join(root, "messages");

const MAIL = {
  hello: "Hello {name}",
  rows: "{count, plural, one {{count} row} other {{count} rows}}",
  guide: "Read <link>the guide</link>",
  only: "Only English",
};

test("language order: person, workspace, English; unknown values are ignored", () => {
  assert.equal(pickLocale(["en", "hi"], "hi", "en"), "hi");
  assert.equal(pickLocale(["en", "hi"], undefined, "hi"), "hi");
  assert.equal(pickLocale(["en", "hi"], "../../etc", { a: 1 }), "en");
});

test("fallback per message, a missing file, placeholders and plurals", () => {
  const root = messages(project({ "messages/en/mail.json": MAIL, "messages/en/other.json": { a: "A" }, "messages/hi/_meta.json": META, "messages/hi/mail.json": { hello: "नमस्ते {name}" } }));
  const t = translator("hi", "mail", root);
  assert.equal(t("hello", { name: "Asha" }), "नमस्ते Asha");
  assert.equal(t("only"), "Only English");
  assert.equal(t("rows", { count: 1 }), "1 row");
  assert.equal(t("rows", { count: 1000 }), "1000 rows");
  assert.equal(translator("hi", "other", root)("a"), "A");
  assert.equal(translator("zz", "mail", root)("hello", { name: "A" }), "Hello A");
  assert.deepEqual(Object.keys(loadMessages("en", ["mail", "../mail"], root)), ["mail"]);
});

test("values people typed stay text", () => {
  const root = messages(project({ "messages/en/mail.json": MAIL }));
  const t = translator("en", "mail", root);
  for (const name of ["<script>alert(1)</script>", "{count}", "<link>x</link>", "'{'", "$& $1"]) assert.equal(t("hello", { name }), `Hello ${name}`);
  assert.equal(t.markup("guide", { link: (c) => `[${c}]` }), "Read [the guide]");
});

test("the translator runs under plain tsx", () => {
  const root = messages(project({ "messages/en/mail.json": MAIL }));
  const script = join(dirname(root), "run.mts");
  writeFileSync(script, `import { translator } from ${JSON.stringify(resolve("src/i18n/translator.ts"))};\nprocess.stdout.write(translator(null, "mail", ${JSON.stringify(root)})("hello", { name: "Asha" }));\n`);
  assert.equal(execFileSync(resolve("node_modules/.bin/tsx"), [script], { encoding: "utf8" }), "Hello Asha");
});

test("a good project passes", () => {
  const root = project({
    "messages/en/mail.json": { ...MAIL, status: { on: "On", off: "Off" }, nav: { a: "A" }, q: "It's '{'literal'}' '<'a@b>" },
    "src/a.tsx": `function A() { const t = useTranslations("mail"); const n = useTranslations("mail.nav");
      return [t("hello"), t.rich("guide"), t(\`status.\${s}\`), t(c ? "rows" : "only"), t("q"), menu(n)]; }`,
  });
  assert.deepEqual(check(root), []);
});

test("i18n-check catches each failure", () => {
  const cases: [RegExp, Record<string, unknown>][] = [
    [/x\.a is not used/, { "messages/en/x.json": { a: "A" } }],
    [/"x\.gone" is missing/, { "messages/en/x.json": {}, "src/a.ts": `async function f() { const t = await getTranslations({ namespace: "x" }); t("gone"); }` }],
    [/"mail\.gone" is missing/, { "server/a.ts": `const t = translator(l, "mail"); t.markup("gone");` }],
    [/hi: x\.a is missing/, { "messages/en/x.json": { a: "A" }, "messages/hi/_meta.json": META }],
    [/hi: x\.b is not in English/, { "messages/en/x.json": {}, "messages/hi/_meta.json": META, "messages/hi/x.json": { b: "B" } }],
    [/placeholders differ/, { "messages/en/x.json": { a: "Hi {name}" }, "messages/hi/_meta.json": META, "messages/hi/x.json": { a: "Hi {naam}" } }],
    [/placeholders differ/, { "messages/en/x.json": { a: "<b>Hi</b>" }, "messages/hi/_meta.json": META, "messages/hi/x.json": { a: "Hi" } }],
    [/Unclosed|Bad placeholder/, { "messages/en/x.json": { a: "Hi {name" } }],
    [/needs an "other"/, { "messages/en/x.json": { a: "{n, plural, one {x}}" } }],
    [/format the value in code/, { "messages/en/x.json": { a: "{d, date}" } }],
    [/HTML tag/, { "messages/en/x.json": { a: "<div>x</div>" } }],
    [/HTML/, { "messages/en/x.json": { a: '<link href="x">y</link>' } }],
    [/HTML/, { "messages/en/x.json": { a: "a<br/>b" } }],
    [/HTML entity/, { "messages/en/x.json": { a: "A&nbsp;B" } }],
    [/not closed/, { "messages/en/x.json": { a: "<b>x" } }],
    [/has a dot/, { "messages/en/x.json": { "a.b": "A" } }],
    [/x\.json/, { "messages/en/x.json": "{" }],
    [/_meta\.json/, { "messages/hi/x.json": {} }],
  ];
  for (const [expected, files] of cases) {
    const problems = check(project(files));
    assert.ok(problems.some((p) => expected.test(p)), `${expected}: ${problems.join(" | ")}`);
  }
});

test("english forms match the inventory's way of writing", () => {
  assert.ok(parseMessage("a < b, 2 > 1 & more"));
  const forms = englishForms("Read <link>the guide</link> for {name}");
  for (const s of ["Read the guide for {}", "Read", "the guide", "for"]) assert.ok(forms.has(s), s);
  const plural = englishForms("{n, plural, one {{n} row} other {{n} rows}}");
  for (const s of ["{} row", "{} rows", "rows", "{} row{}"]) assert.ok(plural.has(s), s);
  const moved = englishForms("Moved {n, plural, one {{n} row} other {{n} rows}} to Trash");
  for (const s of ["Moved {} {} to Trash", "Moved {} row{} to Trash"]) assert.ok(moved.has(s), s);
  assert.equal(moved.has("Removed {} {} to Trash"), false);
});

test("i18n-add starts a language from English and never overwrites", () => {
  const root = project({ "messages/en/x.json": { a: "A" }, "src/a.ts": `const t = translator(l, "x"); t("a");` });
  addLanguage("hi", root);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "messages/hi/x.json"), "utf8")), { a: "A" });
  assert.equal(listLanguages(messages(root)).find((l) => l.code === "hi")?.name, "Hindi");
  assert.deepEqual(check(root), []);
  assert.throws(() => addLanguage("hi", root), /already exists/);
  assert.throws(() => addLanguage("../x", root), /not a language code/);
});

test("the test language lengthens text and keeps everything a message needs", () => {
  assert.equal(pseudo("Save"), "Šávéé");
  const message = "Read <link>the guide</link>, {name}: {count, plural, one {{count} row} =0 {no rows} other {{count} rows}} '{'literal'}' It's {kind, select, page {a page} other {# x}}";
  const long = pseudo(message);
  for (const kept of ["<link>", "</link>", "{name}", "{count, plural, one {{count} ", "} =0 {", "} other {{count} ", "'{'", "'}'", "{kind, select, page {", "} other {# "]) assert.ok(long.includes(kept), `${kept}: ${long}`);
  assert.deepEqual(parseMessage(long).length, parseMessage(message).length);
  const plain = "Restore the previous version of this page";
  const grown = pseudo(plain).length / plain.length;
  assert.ok(grown > 1.25 && grown < 1.45, String(grown));
});

test("the test language is offered and translated outside production only", () => {
  const root = messages(project({ "messages/en/mail.json": MAIL }));
  assert.ok(listLanguages(root).some((l) => l.code === "en-XA"));
  assert.match(translator("en-XA", "mail", root)("hello", { name: "Asha" }), /^Ĥ.* Asha$/);
  const env = process.env as Record<string, string | undefined>;
  const before = env.NODE_ENV;
  env.NODE_ENV = "production";
  try {
    assert.ok(!listLanguages(root).some((l) => l.code === "en-XA"));
    assert.equal(translator("en-XA", "mail", root)("hello", { name: "Asha" }), "Hello Asha");
  } finally {
    env.NODE_ENV = before;
  }
});

test("fixed text in a component fails; translated text, samples, brands, units and symbols pass", () => {
  const bad = `export const A = ({ on }) => <div title="Delete page"><p>Hello there</p><input placeholder={on ? "Search" : \`Find \${on}\`} aria-label="Close" />{on && "Saved"}</div>;`;
  const good = `export const A = ({ t, on, k }) => <div className="Big box" title={t("x")} data-kind="Big"><kbd>Enter</kbd><code>Price * Qty</code>
    <span aria-label={k === "Page title" ? t("x") : ""}>{t("x")} PBS · Google Drive 12 px, 5 MB ⌘K</span><a href="https://example.com" placeholder="https://">→</a>{on ? "" : null}</div>;`;
  const files = (source: string) => ({ "messages/en/x.json": { x: "X" }, "src/a.ts": `const t = translator(l, "x"); t("x");`, "src/components/a.tsx": source });
  const found = check(project(files(bad))).map((p) => /fixed text "(.*)": move/.exec(p)?.[1]).sort();
  assert.deepEqual(found, ["Close", "Delete page", "Find {}", "Hello there", "Saved", "Search"]);
  assert.deepEqual(check(project(files(good))), []);
  // Allowed by name, by file or folder; an entry that matches nothing is an error itself.
  const root = project(files(`export const A = () => <p>Hello</p>;`));
  assert.deepEqual(check(root, [{ file: "src/components/a.tsx", text: "Hello", reason: "r" }]), []);
  assert.deepEqual(check(root, [{ file: "src/components/", reason: "r" }]), []);
  assert.match(check(root, [{ file: "src/components/", reason: "r" }, { file: "src/components/gone.tsx", reason: "r" }]).join(), /gone\.tsx.*matches nothing/);
});

test("this repository passes i18n:check", () => assert.deepEqual(check(), []));

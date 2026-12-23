/* The OAuth page's blocked states: "connector is off" offers a way back into the app. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import messages from "../../../../messages/en/public.json";

// Consent.tsx sits beside its server action; the card itself needs nothing from the server.
const require = createRequire(import.meta.url);
const actions = require.resolve("./actions");
require.cache[actions] = { id: actions, filename: actions, loaded: true, exports: { decideAction: async () => ({}) } } as never;
const { NextIntlClientProvider } = require("next-intl") as typeof import("next-intl"); // the same copy Consent gets
const { Notice } = require("./Consent") as typeof import("./Consent");

const html = (kind: "off" | "bad") => renderToStaticMarkup(createElement(NextIntlClientProvider, { locale: "en", messages: { public: messages }, children: createElement(Notice, { kind }) }));

test("connector off: a plain link back to the app", () => {
  assert.match(html("off"), /<a [^>]*href="\/"[^>]*>Go to PBS<\/a>/);
  assert.doesNotMatch(html("bad"), /href="\/"/);
});

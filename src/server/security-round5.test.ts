/*
 * Security review round 5 (S1, S2, S3, S5, S6, S7 and the HEIC size check). No database and no network beyond loopback.
 */
import assert from "node:assert/strict";
import net from "node:net";
import { createRequire } from "node:module";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { makeZip, readZip } from "@/lib/zip";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (spec: string, exports: object) => {
  const f = req.resolve(spec);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
stub("server-only", {});

// ---- S1: a zip whose end record counts fewer entries than its directory holds ----------------------------------------
const twoFiles = () => Buffer.from(makeZip([{ name: "a.txt", data: Buffer.from("a") }, { name: "b.txt", data: Buffer.from("b".repeat(1000)) }]));

test("S1: a zip with more entries than it counts is refused", () => {
  const zip = twoFiles();
  const end = zip.length - 22;
  assert.equal(readZip(zip).length, 2);
  zip.writeUInt16LE(1, end + 8);
  zip.writeUInt16LE(1, end + 10);
  assert.throws(() => readZip(zip), /damaged/);
});

test("S1: zip64 is refused", () => {
  for (const [at, value] of [[10, 0xffff], [12, 0xffffffff]] as const) {
    const zip = twoFiles();
    const end = zip.length - 22;
    if (value === 0xffff) zip.writeUInt16LE(value, end + at);
    else zip.writeUInt32LE(value, end + at);
    assert.throws(() => readZip(zip), /zip64|too many|damaged/i);
  }
});

test("S1: exceljs is given only bytes rebuilt from the checked entries", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("S").addRows([["Name"], ["x"]]);
  const made = Buffer.from(await wb.xlsx.writeBuffer());
  // The parse runs in a worker: what it is handed is read at its door.
  const req = createRequire(`${process.cwd()}/src/server/x.ts`);
  const door = req.resolve("./parse-worker.ts");
  const real = req(door) as typeof import("./parse-worker");
  const kept = req.cache[door];
  let given: Uint8Array | null = null;
  req.cache[door] = { id: door, filename: door, loaded: true, exports: { ...real, parseInWorker: (task: { kind: "xlsx"; bytes: Uint8Array }) => ((given = task.bytes), real.parseInWorker(task)) } } as never;
  delete req.cache[req.resolve("./spreadsheet.ts")];
  try {
    const { parseSpreadsheetBuffer } = req("./spreadsheet.ts") as typeof import("./spreadsheet");
    const [sheet] = await parseSpreadsheetBuffer("a.xlsx", made);
    assert.deepEqual(sheet.rows, [{ Name: "x" }]);
    assert.ok(given, "the parser was called");
    assert.deepEqual(Buffer.from(given!), Buffer.from(makeZip(readZip(made), { store: true })));
  } finally {
    req.cache[door] = kept;
  }
});

// ---- S2: SMTP hosts --------------------------------------------------------------------------------------------------
/** A loopback "internal" mail port that counts who reaches it. */
async function listener() {
  let hits = 0;
  const server = net.createServer((s) => {
    hits++;
    s.end("INTERNAL-BANNER\r\n");
  });
  await new Promise<void>((ok, bad) => server.once("error", bad).listen(2525, "127.0.0.1", ok));
  return { hits: () => hits, close: () => new Promise((ok) => server.close(ok)) };
}
const smtp = (host: string) => ({ host, port: 2525, secure: false, user: "", fromName: "PBS", fromAddress: "zz@example.com" });

test("S2: numeric and hex host forms are refused at save", async () => {
  const { smtpTargetError } = await import("./smtp-host");
  for (const host of ["127.1", "0x7f.1", "0x7f.0x1", "10.1", "0177.0.0.1", "192.168.257"]) assert.ok(smtpTargetError(host, 587), host);
  for (const host of ["smtp.example.com", "8.8.8.8", "mx1.mail-24.example.co.in"]) assert.equal(smtpTargetError(host, 587), null, host);
});

test("S2: the collab mailer and reminders never reach a private address", async () => {
  const inside = await listener();
  try {
    const { sendMail } = await import("./mail-transport-shared");
    for (const host of ["127.1", "0x7f.1", "localhost"]) {
      const r = await sendMail({ mode: "smtp", smtp: smtp(host) }, { to: "a@example.com", subject: "s", html: "h", text: "t" });
      assert.equal(r.status, "failed", host);
      assert.doesNotMatch(r.error ?? "", /INTERNAL-BANNER|127\.0\.0\.1/, host);
    }
    const { sendReminderEmails } = await import("../../server/reminders");
    const written: unknown[][] = [];
    const sql = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?");
        if (/from workspaces where id = any/.test(q)) return [{ id: "w", email: { mode: "smtp", smtp: smtp("127.1") } }];
        if (/from users u join workspaces/.test(q)) return [{ id: "u", email: "a@example.com", settings: {}, ws_settings: {} }];
        written.push(values);
        return [];
      },
      { json: (v: unknown) => v },
    );
    await sendReminderEmails(sql as never, [{ workspace_id: "w", user_id: "u", page_id: "p", title: "ZZ", blockId: "", message: "" } as never]);
    assert.ok(JSON.stringify(written).includes("failed"), "recorded as failed");
    assert.equal(inside.hits(), 0, "nothing reached the loopback port");
  } finally {
    await inside.close();
  }
});

test("S2: connects to the checked address, verifies TLS against the name, leaves the operator's host alone", async () => {
  const H = await import("./smtp-host");
  const real = H.smtpNet.lookup;
  H.smtpNet.lookup = async (host) => (host === "mixed.example" ? [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }] : [{ address: "2606:4700::1", family: 6 }, { address: "93.184.216.34", family: 4 }]);
  try {
    assert.deepEqual(await H.smtpEndpoint({ host: "smtp.example.com", port: 587 }), { host: "93.184.216.34", tls: { servername: "smtp.example.com" } });
    await assert.rejects(H.smtpEndpoint({ host: "mixed.example", port: 587 }), /private network/);
    await assert.rejects(H.smtpEndpoint({ host: "smtp.example.com", port: 5432 }), /mail port/);
    const { platformEmailConfig } = await import("@/lib/platform-mail");
    const operator = platformEmailConfig({ PBS_SMTP_HOST: "127.0.0.1", PBS_SMTP_FROM: "a@example.com", PBS_SMTP_PORT: "1025" })!;
    assert.deepEqual(await H.smtpEndpoint(operator.smtp!), { host: "127.0.0.1" });
  } finally {
    H.smtpNet.lookup = real;
  }
});

// ---- S3 and S5: the access recheck ------------------------------------------------------------------------------------
const id = (n: number, kind = 1) => `${String(n).padStart(8, "0")}-0000-4000-800${kind}-000000000000`;
/** Every person is an active member and owns every page (no teamspace), so full access; `trashed` and `gone` change that per page. */
function fakeSql(state: { trashed?: Set<string>; gone?: Set<string> } = {}) {
  const owner = new Map<string, string>();
  return Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?");
      if (/select role, client_company_id from users/.test(q)) return [{ role: "member", client_company_id: null }];
      if (/from users where id/.test(q)) return [{ workspace_id: "w", role: "member", active: true, removed_at: null }];
      if (/from pages where id/.test(q)) {
        const page = String(values[0]);
        return [{ workspace_id: "w", teamspace_id: null, owner_id: state.gone?.has(page) ? "someone" : id(1, 2), deleted_at: state.trashed?.has(page) ? new Date() : null }];
      }
      if (/with recursive up/.test(q)) return [{ id: String(values[0]), kind: "page", access_restricted: false }];
      void owner;
      return [];
    },
    {},
  ) as never;
}

test("S3: more than 500 pairs are all decided in one pass", async () => {
  const { recheck } = await import("../../server/access-recheck");
  const conns = Array.from({ length: 700 }, (_, n) => ({ userId: id(1, 2), pageId: id(n), claim: "edit" as const }));
  const gone = new Set([conns[699].pageId]);
  const out = await recheck(fakeSql({ gone }), conns);
  assert.equal(out.size, 700);
  assert.equal(out.get(conns[699]), "close");
});

test("S5: a page moved to Trash turns open connections read-only, and a restore lifts it", async () => {
  const { recheckHocuspocus } = await import("../../server/access-recheck");
  const page = id(7);
  const editor = { context: { userId: id(1, 2), level: "edit" as const }, readOnly: false, close: () => assert.fail("not closed") };
  const viewer = { context: { userId: id(1, 2), level: "view" as const }, readOnly: true, close: () => assert.fail("not closed") };
  const hp = { documents: new Map([[page, { connections: new Map<typeof editor | typeof viewer, number>([[editor, 1], [viewer, 1]]) }]]) };
  const trashed = new Set([page]);
  await recheckHocuspocus(fakeSql({ trashed }), hp);
  assert.equal(editor.readOnly, true);
  trashed.clear();
  await recheckHocuspocus(fakeSql({ trashed }), hp);
  assert.equal(editor.readOnly, false);
  assert.equal(viewer.readOnly, true, "a view connection stays read-only");
});

// ---- S6: the MCP authorize page never redirects before anyone has pressed anything -----------------------------------
test("S6: an invalid authorize request shows the notice instead of redirecting", async () => {
  const redirects: string[] = [];
  stub("next/navigation", { redirect: (u: string) => { redirects.push(u); throw new Error("REDIRECT"); } });
  stub("next/headers", { headers: async () => new Headers({ host: "pbs.example.com" }) });
  stub("next-intl/server", { getTranslations: async () => (k: string) => k });
  stub("next-intl", { NextIntlClientProvider: () => null, useTranslations: () => (k: string) => k });
  stub("../i18n/request", { areaMessages: async () => ({}) });
  stub("./mcp/oauth", { beginConsent: async () => ({ ok: true, consentId: "c", clientName: "Claude", redirectHost: "claude.ai", allowWrite: true }), getClient: async () => ({ redirectUris: ["https://claude.ai/cb"] }), mcpResource: (o: string) => `${o}/mcp`, oauthOrigin: () => "https://pbs.example.com" });
  stub("./session", { getSignedInUser: async () => ({ workspaceId: "w", name: "Ana" }), getWorkspace: async () => ({ name: "Firm" }) });
  const { default: Page } = req("../app/oauth/authorize/page.tsx") as { default: (p: object) => Promise<{ props: { children: { props: { kind?: string; consentId?: string } } } }> };
  const show = async (q: Record<string, string>) => (await Page({ searchParams: Promise.resolve(q) })).props.children.props;
  const base = { client_id: "c1", redirect_uri: "https://claude.ai/cb" };

  assert.equal((await show({ ...base, response_type: "x" })).kind, "bad");
  assert.equal((await show({ ...base, response_type: "code", state: "s" })).kind, "bad", "no PKCE");
  assert.deepEqual(redirects, []);
  // A valid Claude connection still reaches the consent card.
  const ok = await show({ ...base, response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", resource: "https://pbs.example.com/mcp", scope: "read write", state: "abc" });
  assert.equal(ok.consentId, "c");
});

// ---- S7: the notetaker speech door's ffmpeg ---------------------------------------------------------------------------
test("S7: ffmpeg is stopped past the output size or the time limit", async () => {
  const { toWav } = await import("../../server/stt/bot-stt");
  const { execFileSync } = await import("node:child_process");
  // 60 s of silence: a few KB of FLAC, about 1.9 MB of WAV.
  const flac = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "60", "-f", "flac", "pipe:1"]);
  assert.ok((await toWav(flac)).length > 1_900_000, "a normal window converts");
  await assert.rejects(toWav(flac, { maxBytes: 100_000 }), /too large/);
  await assert.rejects(toWav(flac, { timeoutMs: 1 }), /too long/);
});

// ---- HEIC without a readable size --------------------------------------------------------------------------------------
test("HEIC: a picture whose size can't be read is refused before decoding", async () => {
  const { declaredPixels, normalizeImage } = await import("./heic");
  const bytes = Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic");
  assert.equal(declaredPixels(bytes), 0);
  await assert.rejects(normalizeImage({ bytes, name: "x.heic", mime: "image/heic" }), /size/);
});

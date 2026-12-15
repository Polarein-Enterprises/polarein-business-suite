/*
 * Builds PBS as a project teamspace: a "PRD" page (intro, Part 1, one child page per module 7.0–7.9, appendix)
 * and the project hub pages (Roadmap, Architecture, Decisions, Meeting notes, Runbooks, Docs & links) in the PBS teamspace.
 *
 *   pnpm tsx --env-file=.env scripts/build-pbs-project.ts --source <dir>            dry run (default)
 *   pnpm tsx --env-file=.env scripts/build-pbs-project.ts --source <dir> --apply    create and fill
 *
 * <dir> holds the PRD artifact files as saved locally: v2/md/prd.md, v2/md/plan.md, v2/spec/7.0.md … 7.9.md.
 * Idempotent: pages are found by title under their parent and never duplicated, and no existing page is changed.
 * A page whose body already has text is left alone. Bodies go through the collab server like collab-append.ts does,
 * as Yjs updates in BlockNote's own format: appendBlocks has no table, code block or numbered list, so it can't carry the specs.
 * Markdown is converted by BlockNote's parser; the dry run reports any source words missing from the result.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { serviceToken } from "../src/lib/collab-token";
import { db, schema } from "../src/server/db";

const TEAMSPACE_ID = "ec2d4be5-75ea-4732-af3b-380cf612af28"; // PBS
const PBS_TASKS_ID = "5177689a-837c-4c0c-a53b-b0efbb0080dd"; // PBS Tasks database
const { pages, teamspaces, users } = schema;
const apply = process.argv.includes("--apply");
const srcFlag = process.argv.indexOf("--source");
const SOURCE = srcFlag > 0 ? process.argv[srcFlag + 1] : "";
if (!SOURCE) throw new Error("Pass --source <dir> with the PRD artifact files (v2/md, v2/spec).");

/* ---------- source ---------- */

const read = (rel: string) => readFileSync(join(SOURCE, rel), "utf8");
const prdLines = read("v2/md/prd.md").split("\n");
function between(lines: string[], start: RegExp, end?: RegExp): string {
  const s = lines.findIndex((l) => start.test(l));
  if (s < 0) throw new Error(`PRD heading not found: ${start}`);
  const e = end ? lines.findIndex((l, i) => i > s && end.test(l)) : lines.length;
  if (e < 0) throw new Error(`PRD heading not found after ${start}: ${end}`);
  return lines.slice(s, e).join("\n").trim();
}
const intro = between(prdLines, /^# Polarein Business Suite/, /^## 2\. Problem/);
const part1 = between(prdLines, /^## 2\. Problem/, /^# Part 2:/);
const appendix = between(prdLines, /^# Appendix A:/);

const MODULES = [
  { id: "7.0", name: "Tenancy, accounts and deployment", drops: "Drop 0 (tenancy, accounts, deployment)" },
  { id: "7.1", name: "Workspace and pages", drops: "Drop 0; WS-18 in Drop 3; WS-17 in Drop 4; WS-16 live co-editing in Drop 5" },
  { id: "7.2", name: "Table builder", drops: "Drop 0 (TB-1, TB-2, TB-5); Drop 1 (TB-3, TB-4, TB-6 to TB-15, TB-19); Drop 3 (TB-20); Drop 4 (TB-21)" },
  { id: "7.3", name: "Meetings", drops: "Drop 2 (MT-1 to MT-17, MT-21); Drop 4 (MT-22)" },
  { id: "7.4", name: "Calendar", drops: "Drop 1 (CA-1 to CA-11, CA-13, CA-14)" },
  { id: "7.5", name: "Google Workspace", drops: "Drop 1 (GW-1 to GW-10)" },
  { id: "7.6", name: "Access and clients", drops: "Drop 0 (AC-1 to AC-6); Drop 3 (AC-7 to AC-14, AC-16, AC-17, AC-19 to AC-23, AC-25)" },
  { id: "7.7", name: "Search, notifications and API", drops: "Drop 0 (SN-10 to SN-12); Drop 1 (SN-1 to SN-9, SN-14 to SN-16)" },
  { id: "7.8", name: "General platform", drops: "Drop 0 (GP-1 to GP-4, GP-6 to GP-14)" },
  { id: "7.9", name: "Alerts, automations and connectors", drops: "Drop 1 (AU-1 to AU-6); Drop 4 (AU-7 to AU-11); Drop 5 (AU-13)" },
];

/* ---------- content ---------- */

const PBS_TASKS_LINK = `[PBS Tasks ▸ By module](/p/${PBS_TASKS_ID})`;

const ROADMAP = `Modules in build order. Counts are from PRD section 7 (Essential, Wanted, Later). The drop for each module is from the Build plan, section 6, and the drops run in order without dates (dates are open input 2).

| Module | Name | Essential | Wanted | Later | Build plan drop |
|---|---|---|---|---|---|
| 7.0 | Tenancy, accounts and deployment | not counted in PRD section 7 | | | Drop 0 |
| 7.1 | Workspace and pages | 14 | 4 | 0 | Drop 0; WS-18 Drop 3; WS-17 Drop 4; WS-16 Drop 5 |
| 7.2 | Table builder | 16 | 4 | 0 | Drops 0, 1, 3, 4 (TB-1 to TB-21 as listed in the Build plan) |
| 7.3 | Meetings | 17 | 2 | 3 | Drop 2; MT-22 Drop 4 |
| 7.4 | Calendar | 9 | 4 | 1 | Drop 1 |
| 7.5 | Google Workspace | 10 | 4 | 1 | Drop 1 |
| 7.6 | Access and clients | 20 | 2 | 2 | Drop 0; Drop 3 |
| 7.7 | Search, notifications and API | 15 | 1 | 0 | Drops 0 and 1 |
| 7.8 | General platform | 13 | 1 | 2 | Drop 0 |
| 7.9 | Alerts, automations and connectors | 7 | 5 | 1 | Drop 1; Drop 4; AU-13 in Drop 5 |

Drop 0 is the foundation. The honest first target is Drop 0 plus the core of Drop 1, so Polarein can run on the product daily. The full first version is Drops 0 to 5. Wanted requirements not yet placed in any drop: WS-14, WS-15, TB-16, TB-17, GW-11 to GW-14, SN-13.`;

const ARCHITECTURE = `## Stack

| Layer | PRD choice | As built in this repo |
|---|---|---|
| App | Next.js and TypeScript, one app for laptop and phone | Next.js App Router in src/app, TypeScript, Mantine UI |
| Database | PostgreSQL; rows as JSON next to typed fields; row-level security per firm | PostgreSQL through Drizzle ORM (src/server/db/schema.ts). The PRD names Prisma; the repo uses Drizzle. No row-level security yet: tenancy is deferred, one seeded workspace |
| Pages and co-editing | BlockNote or Tiptap on Yjs, served by Hocuspocus | BlockNote 0.57 on Yjs, Hocuspocus in server/collab.ts. Page bodies are Yjs documents in the page_docs table |
| Live audio for meetings | Streaming speech-to-text and speaker separation | Realtime gateway in server/realtime.ts on REALTIME_PORT |
| Background work | pg-boss queue inside PostgreSQL | Workers in server/: meetings-worker.ts, reminders.ts, recurrence.ts, notify-mentions.ts |
| Speech to text | Sarvam or Deepgram, picked by a Hinglish test | DEEPGRAM_API_KEY and SARVAM_API_KEY; PBS_STT_FAKE for development without keys |
| AI notes | Claude API | ANTHROPIC_API_KEY |
| Sign-in | Google, Microsoft, email one-time codes (Better Auth in the PRD) | Google sign-in with GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (docs/sign-in.md); PBS_DEV_AUTOLOGIN for development |
| Files | Local disk or object storage | UPLOAD_DIR (default uploads/ in the repo); meeting audio in MEETINGS_DATA_DIR (default data/meetings) |
| Hosting | Docker; Vultr with managed PostgreSQL for the hosted version | Not in the repo yet |

## Components

- **Web app** (\`next dev\`, port 3100): src/app, src/components, src/lib, src/server.
- **Collab server** (server/collab.ts, port 1234 by default): Yjs documents for page bodies. It accepts only tokens signed with COLLAB_SECRET.
- **Realtime gateway** (server/realtime.ts, port 1235 by default): live meeting audio, started by the collab process.
- **Database**: PostgreSQL database pbs. Schema in src/server/db/schema.ts, migrations in docs/migrations.
- **Scripts** (scripts/): seed, imports (PBS Tasks, Notion, Reckon-style tables) and this project build.

## Design and rules

- UI rules: DESIGN.md (one token block in src/app/globals.css).
- Agent rules for the code: AGENTS.md.
- Data model notes: docs/workspace-plan.md and docs/spec/.`;

const DECISIONS_NOTE = `Decisions the PRD states, and the answered open inputs of PRD v2. Open inputs still open (1 to 7, 10, 11, 17) are not listed. The PRD gives no per-decision dates, so the date column is the PRD v2 date, 8 Dec 2026.`;

const DECISIONS_TABLE = `| Decision | Date | Context | Outcome | Owner |
|---|---|---|---|---|
| Clients see only what is shared | 8 Dec 2026 (PRD v2) | Client data leaking (rabbit hole 1) | Clients see and act only on what is explicitly shared. New subpages stay internal until shared. "View as client" previews a chosen client. Every client action is logged | Not stated |
| A row follows its table's access | 8 Dec 2026 (PRD v2) | Hiding single rows and fields (rabbit hole 2) | No one is taken off a row, but people can be added. Sensitive work goes in a private teamspace. Sensitive fields can be hidden from chosen roles, guests or clients (AC-25) | Not stated |
| Formulas stay small | 8 Dec 2026 (PRD v2) | How far formulas go (rabbit hole 3) | Maths, dates, text, if/else and values through relations. Anything heavier links to Google Sheets | Not stated |
| Speech service chosen by test | 8 Dec 2026 (PRD v2) | Hindi, Hinglish and who said what (rabbit hole 4) | Picked by testing real team recordings. Speakers are separated and named by people. Voice profiles need consent and can be deleted | Not stated |
| Recording limits | 8 Dec 2026 (PRD v2) | Recording calls and chats (rabbit hole 5) | Online calls record in desktop Chrome (meeting tab plus mic). Company phone lines come through a provider connector with an announcement. Personal phones and personal WhatsApp are never recorded | Not stated |
| Google's sharing wins | 8 Dec 2026 (PRD v2) | Drive permissions (rabbit hole 6) | The app never shows a Drive file the viewer cannot open in Drive, and keeps no copy of Drive. Teamspace folders live in the firm's shared drive | Not stated |
| Separate shared calendar | 8 Dec 2026 (PRD v2) | Calendar clutter and privacy (rabbit hole 7) | Table dates go to a shared calendar such as "Workspace deadlines", never to personal calendars. Other people's events show as busy | Not stated |
| Warn before breaking structure | 8 Dec 2026 (PRD v2) | Editing structure (rabbit hole 8) | Deleting or renaming a field shows what will break. Changing a template never changes projects already made from it | Not stated |
| Isolation enforced by the database | 8 Dec 2026 (PRD v2) | One firm's data reaching another (rabbit hole 9) | On the hosted version the database enforces the separation. Polarein staff reach a firm's data only if its Admin allows it for a set time, and that is logged | Not stated |
| Automations only notify | 8 Dec 2026 (PRD v2) | How far automations go (rabbit hole 10) | Alert rules never change data. Rows change only through the workflow builder, Admin-set connectors and recurring rows, each logged. Connectors move data one way | Not stated |
| Hosted or installed, one product | 8 Dec 2026 (PRD v2) | What changed in version 2 | Hosted by Polarein for many firms, or installed on one firm's own server | Not stated (PRD by Chaitanya, for review by Rohit) |
| No fixed built-in modules | 8 Dec 2026 (PRD v2) | No-go list (section 8) | Firms build CRM, HR and similar processes from tables, views and templates | Not stated |
| No team chat | 8 Dec 2026 (PRD v2) | No-go list (section 8) | Conversations stay in the firm's chat app. The workspace sends its alerts there | Not stated |
| No accounting, payments or time tracker | 8 Dec 2026 (PRD v2) | No-go list (section 8) | Invoices, expenses and hours are tracked as tables. Figures can come in through connectors | Not stated |
| Polarein onboards each firm first | 8 Dec 2026 (PRD v2) | Open input 12, answered | At first Polarein sets up and onboards each firm's workspace. Self-serve sign-up comes later | Rohit, Chaitanya |
| Each firm's own Google app first | 8 Dec 2026 (PRD v2) | Open input 15, answered | Each firm connects its own Google app first. Polarein's app goes through Google verification and a yearly security assessment once enough firms use the hosted version | Not stated |
| Clients act on shared pages | 8 Dec 2026 (PRD v2) | Open input 8, answered | Clients can view, comment, approve and fill in forms on what is shared. The firm chooses per page or view (AC-7) | Not stated |
| Dashboards are pages of views | 8 Dec 2026 (PRD v2) | Open input 9 | Proposed, not yet approved: dashboards are pages made of views, with chart and number views (TB-3, TB-14) | Not stated |
| Tally connector is read-only | 8 Dec 2026 (PRD v2) | Open input 13, answered | The Tally connector brings data into the app and never writes into the firm's books (AU-7) | Not stated |
| Calls and WhatsApp through a provider | 8 Dec 2026 (PRD v2) | Open input 14, answered in part | Calls on company numbers and WhatsApp Business come in through a provider (AU-10, AU-11). Which provider, and who pays, is still open | Rohit, Chaitanya |
| Polarein runs every deployment | 8 Dec 2026 (PRD v2) | Open input 16, answered | Polarein runs each hosted or dedicated deployment, on Vultr or on servers it configures for the firm | Not stated |
| Voice enrolment with consent | 8 Dec 2026 (PRD v2) | Open input 19, answered | Each person enrols their voice once inside the app, with consent (MT-21). Client attendees are never asked for a sample | Not stated |
| Duration is a field type | 8 Dec 2026 (PRD v2) | Open input 18, answered | Hours and minutes that add up are one of the field types (TB-2) | Not stated |`;

const MEETINGS = `Meetings and calls are recorded and turned into notes and action items (PRD section 4). One row per meeting.

| Date | Attendees | Summary |
|---|---|---|`;

const RUNBOOK = `## Dev setup

1. Install dependencies with \`pnpm install\`.
2. Create \`.env\` from \`.env.example\`. Keep real values out of git. Variable names are listed below.
3. Start PostgreSQL with the database pbs (DATABASE_URL points at it). Push the schema with \`pnpm db:push\` and seed with \`pnpm db:seed\`.
4. Run \`pnpm dev\`. It starts the web app on port 3100 and the collab server on port 1234. The realtime audio gateway starts with the collab server on port 1235.
5. Open PBS at http://localhost:3100.

## Ports

| Service | Port | Set by |
|---|---|---|
| Web app (next dev) | 3100 | \`next dev -p 3100\` in package.json |
| Collab server (Yjs) | 1234 | COLLAB_PORT; the browser uses NEXT_PUBLIC_COLLAB_URL |
| Realtime audio | 1235 | REALTIME_PORT; NEXT_PUBLIC_REALTIME_URL for the browser |
| PostgreSQL | 5432 | DATABASE_URL |

## Environment variables (names only)

| Name | What it does |
|---|---|
| DATABASE_URL | PostgreSQL connection |
| COLLAB_SECRET | HMAC secret for collab tokens; generate one per environment |
| COLLAB_HOST | Leave unset. 0.0.0.0 opens PBS to everyone on the network |
| APP_SECRET | Encrypts secrets at rest |
| APP_URL | Public address for email links and Google sign-in; required in production |
| PBS_DEV_USER_EMAIL, PBS_DEV_AUTOLOGIN | Development sign-in only |
| GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET | Continue with Google; empty hides the button |
| TRUST_PROXY | Set to 1 only behind a reverse proxy you control |
| DEEPGRAM_API_KEY, SARVAM_API_KEY | Speech to text; at least one is needed for real meetings |
| PBS_STT_FAKE | Development only: meetings work without speech keys |
| ANTHROPIC_API_KEY | Meeting summaries and enhanced notes |
| VOICE_EMBED_URL | Voice profile service (pyannote) |
| UPLOAD_DIR, MEETINGS_DATA_DIR | Where files and meeting audio are stored |
| RECKON_DATABASE_URL, RECKON_URL | Read-only Reckon link for PBS Tasks; optional |

## Checks and imports

- \`pnpm typecheck\` and \`pnpm test\` before a merge.
- \`pnpm import:pbs-tasks\` updates the PBS Tasks table from reckon.tasks.json without duplicates.
- \`pnpm tsx --env-file=.env scripts/build-pbs-project.ts --source <dir>\` is a dry run of this project teamspace; add \`--apply\` to create it.

## Release

The PRD states the hosting model but no release steps. Dedicated installs are one-command Docker installs (PRD section 10). The hosted version runs containers on Vultr with managed PostgreSQL. Write the release steps here when the first hosted release is set up.`;

const DOCS = `- **Repository**: PBS, the folder /Users/aman/Desktop/PBS, branch main. Commit messages start with the task key, for example PBS-7.2.4.
- **PRD and Build plan**: PRD Explorer v2.0, a Claude artifact, with the PRD, the Build plan and the module specs 7.0 to 7.9. Link: https://claude.ai/artifact/LJyiqopHk2fv2nHgngZpYm
- **Tasks**: the PBS Tasks table in this teamspace, one row per PRD requirement, grouped by module.
- **Design**: DESIGN.md (the UI rules and tokens) in the repo root.
- **Agent and code rules**: AGENTS.md and README.md in the repo root.
- **Repo docs**: docs/sign-in.md (sign-in), docs/workspace-plan.md, docs/org-settings-spec.md, docs/inbox-design.md, docs/components-catalogue.md, docs/spec/ (copies of the module specs 7.2 and 7.3).
- **Seed**: reckon.tasks.json, the historical task seed for PBS Tasks.`;

const PRD_PAGE = intro;

/* ---------- plan ---------- */

type Node = { key: string; title: string; icon?: string; parent: string | null; markdown: string };
const nodes: Node[] = [
  { key: "prd", title: "PRD", icon: "📄", parent: null, markdown: PRD_PAGE },
  { key: "part1", title: "Part 1: Product requirements", parent: "prd", markdown: part1 },
  ...MODULES.map((m) => ({
    key: m.id,
    title: `${m.id} — ${m.name}`,
    parent: "prd",
    markdown: `Tasks: see ${PBS_TASKS_LINK}\n\n${read(`v2/spec/${m.id}.md`).trim()}`,
  })),
  { key: "appendix", title: "Appendix A and AI in the product", parent: "prd", markdown: appendix },
  { key: "roadmap", title: "Roadmap", icon: "🗺️", parent: null, markdown: ROADMAP },
  { key: "architecture", title: "Architecture", icon: "🏗️", parent: null, markdown: ARCHITECTURE },
  { key: "decisions", title: "Decisions", icon: "⚖️", parent: null, markdown: `${DECISIONS_NOTE}\n\n${DECISIONS_TABLE}` },
  { key: "meetings", title: "Meeting notes", icon: "🗒️", parent: null, markdown: MEETINGS },
  { key: "runbooks", title: "Runbooks", icon: "🛠️", parent: null, markdown: RUNBOOK },
  { key: "docs", title: "Docs & links", icon: "🔗", parent: null, markdown: DOCS },
];

/* ---------- conversion and checks ---------- */

/** Callout blockquotes that hold tables or lists are unwrapped (BlockNote's parser keeps only a quote's first paragraph). */
function unwrapQuotes(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    if (!/^\s*>/.test(lines[i])) {
      out.push(lines[i++]);
      continue;
    }
    const group: string[] = [];
    while (i < lines.length && /^\s*>/.test(lines[i])) group.push(lines[i++].replace(/^\s*>\s?/, ""));
    const body = group.filter((l) => l.trim());
    const complex = body.length > 1 || body.some((l) => /^\s*(\|| *[-*+] |\d+\. )/.test(l));
    if (!complex) {
      out.push(...group.map((l, k) => (k === 0 ? `> ${l}` : `> ${l}`)));
      continue;
    }
    if (out.length && out[out.length - 1].trim()) out.push("");
    for (const l of group) {
      if (/^\s*\|/.test(l) && out.length && out[out.length - 1].trim() && !/^\s*\|/.test(out[out.length - 1])) out.push("");
      out.push(l);
    }
    out.push("");
  }
  return out.join("\n");
}


const [ts] = await db.select().from(teamspaces).where(eq(teamspaces.id, TEAMSPACE_ID));
if (!ts) throw new Error(`No PBS teamspace ${TEAMSPACE_ID}.`);
const [me] = await db.select().from(users).where(eq(users.email, process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com"));
if (!me) throw new Error("Run pnpm db:seed first.");
const editor = ServerBlockNoteEditor.create(undefined, getDocument());

function collectText(v: unknown, out: string[]) {
  if (Array.isArray(v)) for (const x of v) collectText(x, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      if (k === "text" && typeof x === "string") out.push(x);
      else if (k !== "props") collectText(x, out);
    }
}
const words = (s: string) => s.replace(/^\s*>?\s*\d+\.\s/gm, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** The first source line holding a word (for the report). */
function sourceLine(source: string, word: string): string {
  return (source.split("\n").find((l) => l.includes(word)) ?? "").trim().slice(0, 140);
}
/** Source words that the converted blocks don't contain (a multiset check). */
function missing(source: string, blocks: unknown[]): string[] {
  const out: string[] = [];
  collectText(blocks, out);
  const have = new Map<string, number>();
  for (const w of words(out.join(" "))) have.set(w, (have.get(w) ?? 0) + 1);
  const gone: string[] = [];
  for (const w of words(source)) {
    const n = have.get(w) ?? 0;
    if (n > 0) have.set(w, n - 1);
    else gone.push(w);
  }
  return gone;
}

type Converted = { blocks: Record<string, unknown>[]; gone: string[]; counts: Record<string, number> };
async function convert(markdown: string): Promise<Converted> {
  // A pipe inside a code span in a table row would split the cell, so it is escaped (GFM shows it as a plain pipe).
  const prepared = unwrapQuotes(markdown)
    .split("\n")
    .map((l) => (/^\s*\|/.test(l) ? l.replace(/`[^`]*`/g, (m) => m.replace(/\|/g, "\\|")) : l))
    .join("\n");
  const blocks = (await editor.tryParseMarkdownToBlocks(prepared)) as unknown as Record<string, unknown>[];
  const counts: Record<string, number> = {};
  const walk = (bs: Record<string, unknown>[]) => {
    for (const b of bs) {
      counts[String(b.type)] = (counts[String(b.type)] ?? 0) + 1;
      if (Array.isArray(b.children)) walk(b.children as Record<string, unknown>[]);
    }
  };
  walk(blocks);
  return { blocks, gone: missing(markdown, blocks), counts };
}

/* ---------- collab body write ---------- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Writes the converted blocks into an empty page body through the collab server. Returns false if the body already has text. */
async function writeBody(pageId: string, blocks: Record<string, unknown>[]): Promise<boolean> {
  const src = editor.blocksToYDoc(blocks as never, "document-store");
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url: process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234", name: pageId, document: doc, token: serviceToken(pageId, "capture") });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The page ${pageId} couldn't be reached on collab.`)), 15_000);
      provider.on("synced", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    const fragment = doc.getXmlFragment("document-store");
    const text = fragment.toJSON().replace(/<[^>]+>/g, "").trim();
    if (text) return false;
    doc.transact(() => {
      if (fragment.length > 0) fragment.delete(0, fragment.length);
    });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(src));
    const t0 = Date.now();
    while (provider.unsyncedChanges > 0 && Date.now() - t0 < 30_000) await sleep(100);
    await sleep(300);
    return true;
  } finally {
    provider.destroy();
    doc.destroy();
  }
}

/* ---------- run ---------- */

const touch = { lastEditedBy: me.id, lastEditedAt: new Date(), updatedAt: new Date() };
const ids = new Map<string, string>();
const depth = new Map<string, number>();
let created = 0;
let filled = 0;
const problems: string[] = [];

console.log(apply ? "APPLY: creating pages in PBS" : "DRY RUN: no changes (add --apply to create)");
for (const n of nodes) {
  const parentId = n.parent ? ids.get(n.parent) ?? null : null;
  const parentPending = Boolean(n.parent) && !parentId; // dry run: the parent would be created by this run
  const parentWhere = parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId);
  const conv = await convert(n.markdown);
  const [existing] = parentPending ? [] : await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.teamspaceId, TEAMSPACE_ID), parentWhere, eq(pages.title, n.title), isNull(pages.deletedAt)));
  const d = n.parent ? (depth.get(n.parent) ?? 0) + 1 : 0;
  depth.set(n.key, d);
  const indent = "  ".repeat(d);
  const blockCount = conv.blocks.length;
  const types = Object.entries(conv.counts).map(([t, c]) => `${t}×${c}`).join(" ");
  const note = conv.gone.length ? `  MISSING ${conv.gone.length} words, e.g. ${conv.gone.slice(0, 8).join(" ")}` : "";
  if (conv.gone.length) problems.push(`${n.title}: ${conv.gone.length} words missing, ${conv.gone.slice(0, 12).join(" ")}; first lines: ${conv.gone.slice(0, 2).map((w) => JSON.stringify(sourceLine(n.markdown, w))).join(" / ")}`);

  let id = existing?.id;
  if (!id) {
    const action = apply ? "created" : "would create";
    console.log(`${indent}${action}: ${n.title}  [${blockCount} top blocks: ${types}]${note}`);
    if (apply) {
      const [last] = await db
        .select({ p: pages.position })
        .from(pages)
        .where(and(eq(pages.teamspaceId, TEAMSPACE_ID), parentWhere, isNull(pages.deletedAt)))
        .orderBy(sql`${pages.position} collate "C" desc`)
        .limit(1);
      const [row] = await db
        .insert(pages)
        .values({
          workspaceId: ts.workspaceId,
          teamspaceId: TEAMSPACE_ID,
          parentId,
          kind: "page",
          title: n.title,
          iconEmoji: n.icon ?? null,
          position: generateKeyBetween(last?.p ?? null, null),
          createdBy: me.id,
          ...touch,
        })
        .returning({ id: pages.id });
      id = row.id;
      created++;
    }
  } else {
    console.log(`${indent}exists: ${n.title}  [${id}]${note}`);
  }
  if (id) ids.set(n.key, id);
  if (apply && id && (await writeBody(id, conv.blocks))) filled++;
}

console.log(apply ? `\nCreated ${created} pages, wrote ${filled} bodies.` : `\nDry run: ${nodes.length} pages in the plan. Re-run with --apply to create them.`);
if (problems.length) console.log(`Conversion check, source words not found in the result:\n  ${problems.join("\n  ")}`);
else console.log("Conversion check: every source word is in the converted blocks.");
await db.$client?.end?.().catch(() => {});
process.exit(0);

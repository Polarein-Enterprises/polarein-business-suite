/*
 * BlockNote conversions for the Next server (src/server/blocknote.ts), in a worker thread.
 * ServerBlockNoteEditor installs window/document globals and pulls in React's client build; neither may
 * leak into the Next process, and a worker has its own globals and module graph. Plain JS so Node loads it
 * without a bundler or loader.
 * ponytail: the default BlockNote schema plus fallbacks for the editor's own blocks (below). A block type the
 * editor adds later and this file doesn't know is dropped by y-prosemirror from these copies; stored pages are
 * never touched by this. Share the editor's schema once it lives in a server-safe module.
 * Page components (src/components/editor/components/) are the one exception: a `component` block spec here
 * turns each into a placeholder naming it, so public links, print and exports say what's there.
 */
import { parentPort } from "node:worker_threads";
import { BlockNoteSchema, createBlockSpec, createInlineContentSpec, createVideoBlockConfig, defaultBlockSpecs, defaultInlineContentSpecs } from "@blocknote/core";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";
import * as Y from "yjs";
import { safeHref } from "./safe-href.mjs";

const FRAGMENT = "document-store";
const dom = getDocument();
// ponytail: names copied from CATALOGUE in src/lib/components.ts (this plain .mjs can't import TypeScript).
const COMPONENT_NAMES = { table: "Linked table", chart: "Chart", kpi: "Number", progress: "Progress", mytasks: "My tasks", agenda: "Agenda", people: "Team", children: "Subpages", toc: "Table of contents", button: "New-row button", form: "Form" };
const placeholder = (block) => {
  const el = dom.createElement("p");
  el.setAttribute("data-pbs-component", block.props.kind);
  el.textContent = `${COMPONENT_NAMES[block.props.kind] ?? "Component"}: a live component, shown to people signed in to PBS.`;
  return { dom: el };
};
const component = createBlockSpec(
  { type: "component", propSchema: { kind: { default: "table" }, config: { default: "{}" } }, content: "none" },
  { render: placeholder, toExternalHTML: placeholder },
);

/*
 * Videos (src/components/editor/VideoBlocks.tsx) as a poster that links to the video: YouTube, Vimeo and Loom
 * embeds and uploads. Public links and print never get an iframe or a player. Other embeds are a plain link.
 * ponytail: thumbnail rules copied from thumbSrc and THUMB_HOSTS in src/lib/embeds.ts.
 */
const THUMB_HOSTS = new Set(["i.ytimg.com", "i.vimeocdn.com", "cdn.loom.com"]);
const thumbSrc = (s) => {
  if (/^\/api\/files\/[0-9a-f-]{36}$/.test(s)) return s;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && THUMB_HOSTS.has(u.hostname) && !u.port && !u.username ? `/api/thumb?u=${encodeURIComponent(s)}` : "";
  } catch {
    return "";
  }
};
const VIDEO_LINK = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com|player\.vimeo\.com|loom\.com)\//i;
const fmt = (sec) => {
  const s = Math.round(sec), m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
};
const el = (tag, attrs = {}, ...kids) => {
  const e = dom.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) e.append(k);
  return e;
};
const videoFigure = ({ href, poster, title, label, duration, caption }) => {
  const img = poster ? el("img", { src: poster, alt: title || "Video" }) : el("span", { "data-pbs-video-blank": "" });
  const fig = el("figure", { "data-pbs-video": "" }, el("a", { href: safeHref(href) ?? "#", target: "_blank", rel: "noopener noreferrer" }, img, el("span", { "data-pbs-video-play": "" }, "▶")));
  fig.append(el("figcaption", {}, [title || label, duration > 0 ? fmt(duration) : "", caption].filter(Boolean).join(" · ")));
  return { dom: fig };
};
const embedHTML = (block) => {
  const { url, title, thumb, duration, caption } = block.props;
  if (!/^https?:\/\//i.test(url)) return { dom: el("span") };
  if (VIDEO_LINK.test(url) && (thumb || /youtu/i.test(url))) return videoFigure({ href: url, poster: thumbSrc(thumb), title, label: "Watch the video", duration, caption });
  return { dom: el("p", {}, el("a", { href: url }, title || url)) };
};
const embed = createBlockSpec(
  { type: "embed", propSchema: { url: { default: "" }, title: { default: "" }, thumb: { default: "" }, duration: { default: 0 }, caption: { default: "" } }, content: "none" },
  { render: embedHTML, toExternalHTML: embedHTML },
);
const baseVideo = createVideoBlockConfig({});
const videoHTML = (block) => {
  const { url, name, posterUrl, duration, caption } = block.props;
  if (!url) return { dom: el("span") };
  return videoFigure({ href: url, poster: thumbSrc(posterUrl), title: "", label: name || "Video", duration, caption });
};
const video = createBlockSpec(
  { ...baseVideo, propSchema: { ...baseVideo.propSchema, posterUrl: { default: "" }, duration: { default: 0 } } },
  { render: videoHTML, toExternalHTML: videoHTML },
);
/*
 * 5B: readable fallbacks for the editor's other blocks (src/components/editor/blocks.tsx, page/Board.tsx), so
 * exports, print and public links keep them: a callout as a quote with its emoji, columns as side-by-side
 * boxes, a board as its images, files and notes in order, mentions as text (a page mention links to it).
 * Text goes in through textContent / append, never as markup; URLs only http(s) or same-origin paths.
 */
const calloutHTML = (block) => {
  const text = el("span", { "data-pbs-callout-text": "" });
  const icon = block.props.icon && !block.props.icon.startsWith("icon:") ? [el("span", { "data-pbs-callout-icon": "" }, block.props.icon), " "] : [];
  return { dom: el("blockquote", { "data-callout": "" }, ...icon, text), contentDOM: text };
};
const callout = createBlockSpec(
  { type: "callout", propSchema: { icon: { default: "icon:bulb" }, iconUrl: { default: "" } }, content: "inline" },
  { render: calloutHTML, toExternalHTML: calloutHTML },
);
const frame = (className) => () => {
  const d = el("div", { class: className });
  return { dom: d, slot: d };
};
const columnList = createBlockSpec(
  { type: "columnList", propSchema: {}, content: "none", layoutOnly: true, children: { allow: ["column"], min: 2 } },
  { renderFrame: frame("pbs-columns") },
);
const column = createBlockSpec({ type: "column", propSchema: {}, content: "none", layoutOnly: true, placeable: "namedOnly" }, { renderFrame: frame("pbs-column") });
const boardHTML = (block) => {
  let items = [];
  try {
    items = JSON.parse(block.props.items);
  } catch {}
  const box = el("div", { "data-pbs-board": "" });
  for (const i of Array.isArray(items) ? items : []) {
    const url = safeHref(i?.url);
    if (i?.kind === "image" && url) box.append(el("p", {}, el("img", { src: url, alt: String(i.name ?? "") })));
    else if (i?.kind === "file" && url) box.append(el("p", {}, el("a", { href: url }, String(i.name || "File"))));
    else if (i?.kind === "text" && i.text) box.append(el("p", {}, String(i.text)));
  }
  return { dom: box };
};
const board = createBlockSpec({ type: "board", propSchema: { items: { default: "[]" }, height: { default: 360 } }, content: "none" }, { render: boardHTML, toExternalHTML: boardHTML });
const mentionHTML = (ic) => {
  const { kind, id, label } = ic.props;
  if (kind === "page" && /^[0-9a-f-]{36}$/.test(id)) return { dom: el("a", { href: `/p/${id}`, "data-pbs-mention": "page" }, label || "Untitled") };
  return { dom: el("span", { "data-pbs-mention": kind }, kind === "date" ? label || id : `@${label || "someone"}`) };
};
const mention = createInlineContentSpec(
  { type: "mention", propSchema: { kind: { default: "user", values: ["user", "page", "date"] }, id: { default: "" }, label: { default: "" }, mid: { default: "" }, by: { default: "" } }, content: "none" },
  { render: mentionHTML, toExternalHTML: mentionHTML },
);
/* A link chip is its title with its address, a reminder its date (UTC: the worker knows no reader's zone). A blanked chip keeps its title. */
const linkMentionHTML = (ic) => {
  const { url, title } = ic.props;
  const href = url ? safeHref(url) : null;
  return { dom: href ? el("a", { href }, title || url) : el("span", {}, title || url) };
};
const linkMention = createInlineContentSpec(
  { type: "linkMention", propSchema: { url: { default: "" }, title: { default: "" }, icon: { default: "" } }, content: "none" },
  { render: linkMentionHTML, toExternalHTML: linkMentionHTML },
);
const reminderHTML = (ic) => {
  const at = new Date(ic.props.at);
  return { dom: el("span", { "data-pbs-reminder": "" }, ic.props.at && !Number.isNaN(at.getTime()) ? `@${at.toISOString().slice(0, 16).replace("T", " ")} UTC (reminder)` : "@reminder") };
};
const reminder = createInlineContentSpec(
  { type: "reminder", propSchema: { at: { default: "" }, mid: { default: "" }, by: { default: "" } }, content: "none" },
  { render: reminderHTML, toExternalHTML: reminderHTML },
);
/* end 5B */
/*
 * 4A: equations export as $$…$$ and $…$ (Markdown keeps the LaTeX), a link-to-page block as a link with
 * the title it was linked with. Copies of src/components/editor/blocks/{equation,linkToPage}.tsx.
 */
const plain = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((t) => t.text ?? "").join("") : "");
const sourceDOM = (tag) => () => {
  const d = el(tag, { "data-pbs-equation": "" });
  return { dom: d, contentDOM: d };
};
const equation = createBlockSpec(
  { type: "equation", propSchema: {}, content: "plain" },
  { render: sourceDOM("p"), toExternalHTML: (block) => ({ dom: el("p", { "data-pbs-equation": "" }, `$$${plain(block.content)}$$`) }) },
);
const inlineEquation = createInlineContentSpec(
  { type: "inlineEquation", propSchema: {}, content: "plain" },
  { render: sourceDOM("span"), toExternalHTML: (ic) => ({ dom: el("span", { "data-pbs-equation": "" }, `$${plain(ic.content)}$`) }) },
);
const linkToPageHTML = (block) => {
  const { pageId, title } = block.props;
  return { dom: /^[0-9a-f-]{36}$/.test(pageId) ? el("p", {}, el("a", { href: `/p/${pageId}` }, title || "Untitled")) : title ? el("p", {}, title) : el("span") }; // a blanked link still says why
};
const linkToPage = createBlockSpec({ type: "linkToPage", propSchema: { pageId: { default: "" }, title: { default: "" } }, content: "none" }, { render: linkToPageHTML, toExternalHTML: linkToPageHTML });
const meetingLinkHTML = (block) => {
  const { meetingId, title } = block.props;
  return { dom: /^[0-9a-f-]{36}$/.test(meetingId) ? el("p", {}, el("a", { href: `/meetings/${meetingId}` }, title || "Untitled meeting")) : title ? el("p", {}, title) : el("span") };
};
const meetingLink = createBlockSpec({ type: "meetingLink", propSchema: { meetingId: { default: "" }, title: { default: "" }, heldAt: { default: "" } }, content: "none" }, { render: meetingLinkHTML, toExternalHTML: meetingLinkHTML });
/* 7.5: a Drive file exports as its name (the link id means nothing outside PBS, and a Drive address isn't every reader's to open). */
const driveFileHTML = (block) => ({ dom: el("p", { "data-pbs-drive": "" }, block.props.name || "Drive file") });
const driveFolderHTML = (block) => ({ dom: el("p", { "data-pbs-drive": "" }, block.props.name || "Drive folder") });
const drive_folder = createBlockSpec({ type: "drive_folder", propSchema: { linkId: { default: "" }, name: { default: "" }, view: { default: "list" }, sort: { default: "name" } }, content: "none" }, { render: driveFolderHTML, toExternalHTML: driveFolderHTML });
const drive_file = createBlockSpec({ type: "drive_file", propSchema: { linkId: { default: "" }, name: { default: "" }, display: { default: "card", values: ["card", "preview", "inline"] }, height: { default: 0 } }, content: "none" }, { render: driveFileHTML, toExternalHTML: driveFileHTML });
/* end 4A */
/* Page calculations and graphs (src/lib/calc): export as one line of text, from the last result kept in the block. */
const calcText = (block) => {
  let c = {};
  try {
    c = JSON.parse(block.props.config);
  } catch {}
  const v = c.mode === "formula" ? c.last : c.value;
  const shown = v && typeof v === "object" && !Array.isArray(v) ? "" : Array.isArray(v) ? `[${v.slice(0, 6).join(", ")}]` : String(v ?? "");
  return { dom: el("p", { "data-pbs-calc": "" }, `${c.label || c.name || "Calculation"}: ${shown}${typeof v === "number" && c.unit ? ` ${c.unit}` : ""}`) };
};
const calc = createBlockSpec({ type: "calc", propSchema: { config: { default: "{}" } }, content: "none" }, { render: calcText, toExternalHTML: calcText });
const graphText = (block) => {
  let c = {};
  try {
    c = JSON.parse(block.props.config);
  } catch {}
  return { dom: el("p", { "data-pbs-graph": "" }, `Graph${c.title ? `: ${c.title}` : ""}`) };
};
const graph = createBlockSpec({ type: "graph", propSchema: { config: { default: "{}" } }, content: "none" }, { render: graphText, toExternalHTML: graphText });
/* end calc */
/*
 * Blocks whose content lives elsewhere (a table, a list of meetings, a synced block) say so: a type left out here is
 * dropped with everything under it. Public links put their own note over these (src/server/public-share.ts).
 */
const inApp = (type, propSchema, label) => {
  const render = (block) => ({ dom: label ? el("p", {}, label(block)) : el("span") });
  return createBlockSpec({ type, propSchema: Object.fromEntries(propSchema.map((p) => [p, { default: "" }])), content: "none" }, { render, toExternalHTML: render })();
};
const elsewhere = {
  inlineTable: inApp("inlineTable", ["databaseId", "viewId", "seed", "hostBlock"], () => "Inline table (open in PBS to view)"),
  linkedView: inApp("linkedView", ["databaseId", "viewId"], () => "Linked database view (open in PBS to view)"),
  meeting_list: inApp("meeting_list", [], () => "Meeting list (open in PBS to view)"),
  synced: inApp("synced", ["syncedId", "label"], () => "Synced block (open in PBS to view)"),
  button: inApp("button", ["config"], (block) => {
    try {
      return String(JSON.parse(block.props.config).label || "Button");
    } catch {
      return "Button";
    }
  }),
  reckon: inApp("reckon", ["databaseId", "overrides"], () => "Reckon report (open in PBS to view)"), // src/modules/reckon
  breadcrumb: inApp("breadcrumb", [], null), // where the page sits: nothing of the page's own
};
const editor = ServerBlockNoteEditor.create(
  {
    schema: BlockNoteSchema.create({
      blockSpecs: { ...defaultBlockSpecs, video: video(), embed: embed(), component: component(), callout: callout(), columnList: columnList(), column: column(), board: board(), equation: equation(), linkToPage: linkToPage(), meetingLink: meetingLink(), drive_file: drive_file(), drive_folder: drive_folder(), calc: calc(), graph: graph(), ...elsewhere },
      inlineContentSpecs: { ...defaultInlineContentSpecs, mention, inlineEquation, linkMention, reminder },
    }),
  },
  dom,
);

function toBlocks(state) {
  if (!state?.length) return [];
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  try {
    return editor.yDocToBlocks(doc, FRAGMENT);
  } catch (e) {
    // A body not in BlockNote's shape (e.g. written by a script) reads as empty rather than failing a whole export.
    console.warn("[blocknote] unreadable page body:", e instanceof Error ? e.message : e);
    return [];
  }
}
const toState = (blocks) => (blocks.length ? Y.encodeStateAsUpdate(editor.blocksToYDoc(blocks, FRAGMENT)) : null);

const ops = {
  types: () => ({ blocks: Object.keys(editor.editor.schema.blockSchema), inline: Object.keys(editor.editor.schema.inlineContentSchema) }),
  // Empty blocks come out holding U+FFFC (an object placeholder) from the server DOM; drop it.
  stateToMarkdown: async (state) => (await editor.blocksToMarkdownLossy(toBlocks(state))).replaceAll("\uFFFC", ""),
  stateToHTML: async (state) => (await editor.blocksToHTMLLossy(toBlocks(state))).replaceAll("\uFFFC", ""),
  // Each top-level block's HTML with its id, for the public link page's block comments (/s/[token]).
  stateToBlocksHTML: async (state) =>
    Promise.all(toBlocks(state).map(async (b) => ({ id: b.id, type: b.type, html: (await editor.blocksToHTMLLossy([b])).replaceAll("\uFFFC", "") }))),
  markdownToState: async (md) => toState(await editor.tryParseMarkdownToBlocks(md)),
  blocksToState: (blocks) => toState(blocks),
};

parentPort.on("message", async ({ id, op, arg }) => {
  try {
    parentPort.postMessage({ id, result: await ops[op](arg) });
  } catch (e) {
    parentPort.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});

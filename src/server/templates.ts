"use server";
/*
 * /templates: every page and table template in the workspace, saved ones first, then the built-ins, then
 * saved page components ("My components", src/server/component-actions.ts).
 * Reads plus the description edit; create, rename and delete reuse page-tools.ts and database-actions.ts.
 */
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { BUILTIN_TEMPLATES } from "@/lib/db-templates";
import { BUILTIN_PAGE_TEMPLATES } from "@/lib/page-templates";
import { describeBlocks } from "@/lib/components";
import { blocksToState, stateToHTML, stateToMarkdown } from "./blocknote";
import { db, schema } from "./db";
import { getCurrentUser } from "./session";

const { pageTemplates, dbTemplates, savedComponents, users } = schema;

export type TemplateRow = {
  kind: "page" | "table" | "component";
  /** Saved template id, or the built-in key. */
  id: string;
  builtin: boolean;
  name: string;
  description: string | null;
  icon: string | null;
  creator: string | null;
  mine: boolean;
  createdAt: string | null;
  /** Pages: the first lines of the body. Tables: the column names. Components: what the blocks are. */
  preview: string;
  subpages: number;
};

const fromB64 = (s: string | null) => (s ? new Uint8Array(Buffer.from(s, "base64")) : null);

/** First few lines of a body as plain text: Markdown markers stripped, blanks skipped. */
async function previewOf(state: Uint8Array | null) {
  if (!state) return "";
  const md = await stateToMarkdown(state).catch(() => "");
  return md
    .split("\n")
    .map((l) => l.replace(/^\s*(#+|[-*+]|\d+\.|>)\s*(\[[ xX]\]\s*)?/, "").replace(/[*_`]/g, "").trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" · ")
    .slice(0, 200);
}

export async function listAllTemplates(): Promise<TemplateRow[]> {
  const user = await getCurrentUser();
  const [pageRows, tableRows, componentRows] = await Promise.all([
    db
      .select({ id: pageTemplates.id, name: pageTemplates.name, description: pageTemplates.description, content: pageTemplates.content, createdBy: pageTemplates.createdBy, createdAt: pageTemplates.createdAt, creator: users.name })
      .from(pageTemplates)
      .leftJoin(users, eq(users.id, pageTemplates.createdBy))
      .where(eq(pageTemplates.workspaceId, user.workspaceId))
      .orderBy(desc(pageTemplates.createdAt)),
    db
      .select({ id: dbTemplates.id, name: dbTemplates.name, description: dbTemplates.description, definition: dbTemplates.definition, createdBy: dbTemplates.createdBy, createdAt: dbTemplates.createdAt, creator: users.name })
      .from(dbTemplates)
      .leftJoin(users, eq(users.id, dbTemplates.createdBy))
      .where(eq(dbTemplates.workspaceId, user.workspaceId))
      .orderBy(desc(dbTemplates.createdAt)),
    db
      .select({ id: savedComponents.id, name: savedComponents.name, description: savedComponents.description, blocks: savedComponents.blocks, createdBy: savedComponents.createdBy, createdAt: savedComponents.createdAt, creator: users.name })
      .from(savedComponents)
      .leftJoin(users, eq(users.id, savedComponents.createdBy))
      .where(eq(savedComponents.workspaceId, user.workspaceId))
      .orderBy(desc(savedComponents.createdAt)),
  ]);
  const base = { builtin: false, subpages: 0 } as const;
  const savedPages = await Promise.all(
    pageRows.map(async (t): Promise<TemplateRow> => ({
      ...base,
      kind: "page",
      id: t.id,
      name: t.name,
      description: t.description,
      icon: t.content[0]?.iconEmoji ?? null,
      creator: t.creator,
      mine: t.createdBy === user.id,
      createdAt: t.createdAt.toISOString(),
      preview: await previewOf(fromB64(t.content[0]?.state ?? null)),
      subpages: t.content.length - 1,
    })),
  );
  const builtinPages = await Promise.all(
    BUILTIN_PAGE_TEMPLATES.map(async (t): Promise<TemplateRow> => ({
      kind: "page",
      id: t.key,
      builtin: true,
      name: t.name,
      description: t.description,
      icon: t.icon,
      creator: null,
      mine: false,
      createdAt: null,
      preview: await previewOf(await blocksToState(t.blocks)),
      subpages: 0,
    })),
  );
  const columns = (props: { name: string }[]) => props.map((p) => p.name).join(" · ");
  const savedTables = tableRows.map((t): TemplateRow => ({
    ...base,
    kind: "table",
    id: t.id,
    name: t.name,
    description: t.description,
    icon: t.definition.icon,
    creator: t.creator,
    mine: t.createdBy === user.id,
    createdAt: t.createdAt.toISOString(),
    preview: columns(t.definition.props),
  }));
  const builtinTables = BUILTIN_TEMPLATES.map((t): TemplateRow => ({
    kind: "table",
    id: t.key,
    builtin: true,
    name: t.name,
    description: t.description,
    icon: t.definition.icon,
    creator: null,
    mine: false,
    createdAt: null,
    preview: columns(t.definition.props),
    subpages: 0,
  }));
  const components = componentRows.map((t): TemplateRow => ({
    ...base,
    kind: "component",
    id: t.id,
    name: t.name,
    description: t.description,
    icon: null,
    creator: t.creator,
    mine: t.createdBy === user.id,
    createdAt: t.createdAt.toISOString(),
    preview: describeBlocks(t.blocks as { type: string }[]),
  }));
  return [...savedPages, ...builtinPages, ...savedTables, ...builtinTables, ...components];
}

export type TemplatePreview = { html: string } | { columns: { name: string; type: string }[]; rows: string[] } | { blocks: string[] };

/** Read-only preview for the side sheet: a page body as HTML, or a table's columns and saved row titles. */
export async function previewTemplate(kind: TemplateRow["kind"], id: string): Promise<TemplatePreview | null> {
  const user = await getCurrentUser();
  if (kind === "component") {
    if (!z.uuid().safeParse(id).success) return null;
    const [t] = await db.select({ blocks: savedComponents.blocks }).from(savedComponents).where(and(eq(savedComponents.id, id), eq(savedComponents.workspaceId, user.workspaceId)));
    return t ? { blocks: (t.blocks as { type: string }[]).map((b) => describeBlocks([b])) } : null;
  }
  if (kind === "page") {
    const builtin = BUILTIN_PAGE_TEMPLATES.find((t) => t.key === id);
    if (builtin) return { html: await stateToHTML(await blocksToState(builtin.blocks)) };
    if (!z.uuid().safeParse(id).success) return null;
    const [t] = await db.select({ content: pageTemplates.content }).from(pageTemplates).where(and(eq(pageTemplates.id, id), eq(pageTemplates.workspaceId, user.workspaceId)));
    return t ? { html: await stateToHTML(fromB64(t.content[0]?.state ?? null)) } : null;
  }
  let def = BUILTIN_TEMPLATES.find((t) => t.key === id)?.definition;
  if (!def && z.uuid().safeParse(id).success) {
    const [t] = await db.select({ definition: dbTemplates.definition }).from(dbTemplates).where(and(eq(dbTemplates.id, id), eq(dbTemplates.workspaceId, user.workspaceId)));
    def = t?.definition;
  }
  return def ? { columns: def.props.map((p) => ({ name: p.name, type: p.type })), rows: (def.rows ?? []).map((r) => r.title) } : null;
}

/** One-line description of a saved template; only the person who saved it. Empty clears it. */
export async function setTemplateDescription(kind: TemplateRow["kind"], id: string, description: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await getCurrentUser();
  const v = z.object({ kind: z.enum(["page", "table", "component"]), id: z.uuid(), description: z.string().trim().max(200, "Keep it under 200 characters.") }).safeParse({ kind, id, description });
  if (!v.success) return { ok: false, error: v.error.issues[0]?.message ?? "Check the description." };
  const table = v.data.kind === "page" ? pageTemplates : v.data.kind === "table" ? dbTemplates : savedComponents;
  const [t] = await db.select({ createdBy: table.createdBy }).from(table).where(and(eq(table.id, v.data.id), eq(table.workspaceId, user.workspaceId)));
  if (!t) return { ok: false, error: "That template no longer exists." };
  if (t.createdBy !== user.id) return { ok: false, error: "Only the person who saved this template can change it." };
  await db.update(table).set({ description: v.data.description || null }).where(eq(table.id, v.data.id));
  return { ok: true };
}

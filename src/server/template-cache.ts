import "server-only";
/*
 * Saved templates (page templates, table templates, saved components) are read often and change rarely, so a
 * workspace's copy is kept for 20 minutes (the one place PBS caches user data). Every write below calls
 * dropTemplates(workspaceId), so an edit, new template or delete shows on the next read; the TTL only bounds
 * staleness for things written outside these actions (a person renamed: the creator name on a card). Never used for
 * page bodies: those are live (Yjs). docs/CACHING.md.
 */
import { desc, eq } from "drizzle-orm";
import { ttlCache } from "@/lib/ttl-cache";
import { db, schema } from "./db";

const { pageTemplates, dbTemplates, savedComponents, users } = schema;

async function load(workspaceId: string) {
  const [pages, tables, components] = await Promise.all([
    db
      .select({ id: pageTemplates.id, name: pageTemplates.name, description: pageTemplates.description, content: pageTemplates.content, createdBy: pageTemplates.createdBy, createdAt: pageTemplates.createdAt, creator: users.name })
      .from(pageTemplates)
      .leftJoin(users, eq(users.id, pageTemplates.createdBy))
      .where(eq(pageTemplates.workspaceId, workspaceId))
      .orderBy(desc(pageTemplates.createdAt)),
    db
      .select({ id: dbTemplates.id, name: dbTemplates.name, description: dbTemplates.description, definition: dbTemplates.definition, createdBy: dbTemplates.createdBy, createdAt: dbTemplates.createdAt, creator: users.name })
      .from(dbTemplates)
      .leftJoin(users, eq(users.id, dbTemplates.createdBy))
      .where(eq(dbTemplates.workspaceId, workspaceId))
      .orderBy(desc(dbTemplates.createdAt)),
    db
      .select({ id: savedComponents.id, name: savedComponents.name, description: savedComponents.description, blocks: savedComponents.blocks, createdBy: savedComponents.createdBy, createdAt: savedComponents.createdAt, creator: users.name })
      .from(savedComponents)
      .leftJoin(users, eq(users.id, savedComponents.createdBy))
      .where(eq(savedComponents.workspaceId, workspaceId))
      .orderBy(desc(savedComponents.createdAt)),
  ]);
  return { pages, tables, components };
}

type Templates = Awaited<ReturnType<typeof load>>;
export const TEMPLATE_TTL_MS = 20 * 60_000;
// Kept on globalThis so a dev hot reload keeps one cache (and one set of invalidations).
const g = globalThis as unknown as { pbsTemplateCache?: ReturnType<typeof ttlCache<Templates>> };
const cache = (g.pbsTemplateCache ??= ttlCache<Templates>(TEMPLATE_TTL_MS));

/** Every saved template of the workspace, newest first. Shared by all readers; treat as read-only. */
export const workspaceTemplates = (workspaceId: string) => cache.get(workspaceId, () => load(workspaceId));
/** Call after any template write. */
export const dropTemplates = (workspaceId: string) => cache.drop(workspaceId);

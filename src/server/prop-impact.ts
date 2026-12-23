import "server-only";
/*
 * 7.2.13 (TB-13): gathers everything that depends on a column, for the warning before a delete, rename or
 * retype (src/lib/prop-impact.ts does the matching). Names of things the person can't open are replaced
 * by a neutral phrase, so the warning never leaks a page, table or someone's personal view.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import * as Y from "yjs";
import { analyzePropImpact, impactSummaryLines, redactImpactInput, type ImpactBlock, type ImpactProp, type PropImpact } from "@/lib/prop-impact";
import { db, schema } from "./db";
import { listCalendarSyncsForField } from "./calendar/sources";
import { AppError, pageAccess } from "./pages";
import type { CurrentUser } from "./session";
import { hiddenPropIds } from "./hidden-props";

const { pages, databaseProps, databaseViews } = schema;

/** Component and button blocks in a page body (Yjs state). */
function blocksOf(state: Uint8Array): Omit<ImpactBlock, "pageId" | "pageTitle" | "ownDatabaseId">[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const out: Omit<ImpactBlock, "pageId" | "pageTitle" | "ownDatabaseId">[] = [];
  const walk = (n: Y.XmlElement | Y.XmlFragment) => {
    for (const c of n.toArray()) {
      if (!(c instanceof Y.XmlElement)) continue;
      if (c.nodeName === "component" || c.nodeName === "button") {
        const a = c.getAttributes() as Record<string, unknown>;
        out.push({ type: c.nodeName, kind: typeof a.kind === "string" ? a.kind : undefined, config: typeof a.config === "string" ? a.config : "{}" });
      }
      walk(c);
    }
  };
  walk(doc.getXmlFragment("document-store"));
  return out;
}

export async function propImpactFor(user: CurrentUser, prop: { id: string }, database: { id: string }): Promise<PropImpact> {
  const like = `%${database.id}%`;
  const [localProps, relsHere, views, templates, forms, remoteButtons, dashboards, docs] = await Promise.all([
    db.select().from(databaseProps).where(eq(databaseProps.databasePageId, database.id)),
    db
      .select({ databasePageId: databaseProps.databasePageId })
      .from(databaseProps)
      .where(and(eq(databaseProps.type, "relation"), sql`${databaseProps.config}->'relation'->>'databaseId' = ${database.id}`)),
    db
      .select({ id: databaseViews.id, name: databaseViews.name, databasePageId: databaseViews.databasePageId, hostPageId: databaseViews.hostPageId, ownerId: databaseViews.ownerId, hostPageTitle: pages.title, spec: databaseViews.spec })
      .from(databaseViews)
      .leftJoin(pages, eq(pages.id, databaseViews.hostPageId))
      .where(eq(databaseViews.databasePageId, database.id)),
    db.select({ id: schema.rowTemplates.id, name: schema.rowTemplates.name, defaults: schema.rowTemplates.defaults }).from(schema.rowTemplates).where(eq(schema.rowTemplates.databasePageId, database.id)),
    db.select({ id: schema.databaseForms.id, title: schema.databaseForms.title, fields: schema.databaseForms.fields }).from(schema.databaseForms).where(eq(schema.databaseForms.databasePageId, database.id)),
    db
      .select()
      .from(databaseProps)
      .where(and(eq(databaseProps.type, "button"), ne(databaseProps.databasePageId, database.id), sql`${databaseProps.config}::text like ${like}`)),
    db
      .select({ id: pages.id, title: pages.title, props: pages.props })
      .from(pages)
      .where(and(eq(pages.workspaceId, user.workspaceId), eq(pages.kind, "dashboard"), isNull(pages.deletedAt), sql`${pages.props}::text like ${like}`)),
    // ponytail: scans every page body's bytes for the table id (as getBacklinks does); index block sources if it gets slow.
    db.execute<{ id: string; title: string; state: Uint8Array; parent_kind: string | null; parent_id: string | null }>(sql`
      select p.id, p.title, d.state, p.parent_id, parent.kind as parent_kind
      from page_docs d join pages p on p.id = d.page_id left join pages parent on parent.id = p.parent_id
      where p.workspace_id = ${user.workspaceId} and p.deleted_at is null and position(convert_to(${database.id}, 'UTF8') in d.state) > 0`),
  ]);
  const remoteDbIds = [...new Set(relsHere.map((r) => r.databasePageId).filter((id) => id !== database.id))];
  const remoteProps = remoteDbIds.length ? await db.select().from(databaseProps).where(inArray(databaseProps.databasePageId, remoteDbIds)) : [];
  const docRows = [...docs];

  // Access: every other page named in the warning (host pages, dashboards, page bodies, other tables).
  const ids = new Set<string>([
    ...views.map((v) => v.hostPageId).filter((x): x is string => Boolean(x)),
    ...dashboards.map((d) => d.id),
    ...docRows.map((d) => d.id),
    ...remoteProps.map((p) => p.databasePageId),
    ...remoteButtons.map((p) => p.databasePageId),
  ]);
  const levels = new Map(await Promise.all([...ids].map(async (id) => [id, Boolean((await pageAccess(user, id))?.level)] as const)));
  const canOpen = (id: string) => levels.get(id) === true;

  const input = {
    propId: prop.id,
    databaseId: database.id,
    props: localProps as ImpactProp[],
    remoteProps: remoteProps as ImpactProp[],
    remoteButtons: remoteButtons as ImpactProp[],
    views,
    templates,
    forms: forms.map((f) => ({ id: f.id, title: f.title, fields: ((f.fields as { propId: string; label?: string }[] | null) ?? []).map((x) => ({ propId: x.propId, label: x.label })) })),
    dashboards: dashboards.map((d) => ({
      id: d.id,
      title: d.title || "Untitled dashboard",
      widgets: Array.isArray(d.props?.widgets) ? (d.props.widgets as { kind: string; config?: unknown }[]) : [],
    })),
    blocks: docRows.flatMap((d) => {
      const ownDatabaseId = d.parent_kind === "database" ? d.parent_id : null;
      try {
        return blocksOf(d.state).map((b) => ({ ...b, pageId: d.id, pageTitle: d.title || "Untitled", ownDatabaseId }));
      } catch {
        return [];
      }
    }),
  };
  // AC-25: a column hidden from this person still counts as a dependant, but isn't named.
  const hidden = await hiddenPropIds(user);
  const unnamed = (list: ImpactProp[]) => (hidden.size ? list.map((p) => (hidden.has(p.id) ? { ...p, name: "Hidden column" } : p)) : list);
  const impact = analyzePropImpact(redactImpactInput({ ...input, props: unnamed(input.props), remoteProps: unnamed(input.remoteProps), remoteButtons: unnamed(input.remoteButtons) }, user.id, canOpen));
  // 7.4: calendar sources on this column (the source breaks if the column goes). They sit on this table, which the person can open.
  const calendars = (await listCalendarSyncsForField(prop.id)).map((n) => `Calendar: ${n}`);
  return calendars.length ? { ...impact, blocks: [...impact.blocks, ...calendars], total: impact.total + calendars.length } : impact;
}

export const STALE = "Things changed while you were looking. Review again.";

/** A short fingerprint of what the preview shows (the API token names are a notice, not a dependant). */
export const impactToken = ({ apiTokens: _t, mcpWriters: _w, token: _k, total: _n, ...shown }: PropImpact & { mcpWriters?: number }) =>
  createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 32);

/**
 * Refuses a delete or retype that would break dependents unless the person confirmed it after seeing them. A token is
 * what their preview showed: when that is no longer what there is, nothing changes and they look again (TB-13).
 */
export function requireImpactConfirmed(impact: PropImpact, confirmed: boolean | string) {
  if (typeof confirmed === "string") {
    if (confirmed !== impactToken(impact)) throw new AppError("CONFLICT", STALE);
    return;
  }
  if (confirmed || !impact.total) return;
  throw new AppError("CONFLICT", `This column is used elsewhere (${impactSummaryLines(impact).join("; ")}). Confirm to continue.`);
}

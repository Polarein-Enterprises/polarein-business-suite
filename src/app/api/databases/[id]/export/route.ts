/*
 * GET /api/databases/<id>/export?view=<viewId>&values=raw|formatted&format=csv|xlsx: a table view as CSV or .xlsx (workspace-plan §2.4).
 * Rows go through the view's filter, search, sort and grouping (all rows, not the load limit); columns are the
 * view's visible ones in its order. raw (default): plain numbers, ISO dates, option and person names, what
 * Excel wants. formatted: as the table shows them ("₹1,23,456"). UTF-8 with a BOM. Every export writes an
 * audit_log row "table.export" (§2.3). No view: the table's first tab.
 */
import { settleTable } from "@/server/table-work";
import { resolveUserLocale } from "@/lib/format";
import { hiddenPropIds, stripHidden, withoutHidden } from "@/server/hidden-props";
import { z } from "zod";
import { toCsv } from "@/lib/csv";
import { REGISTRY, textOf, valueOf, type PropCtx } from "@/lib/props/registry";
import type { Prop } from "@/lib/props/types";
import { applyView, type ViewCtx, type ViewGroup } from "@/lib/views/apply";
import { readViewSpec, visibleProps } from "@/lib/views/spec";
import { db, schema } from "@/server/db";
import { getProps, workspacePeople } from "@/server/databases";
import { attachLinks, withReadValues, type LinkItem } from "@/server/relations";
import { AppError, requireDownload } from "@/server/pages";
import { EXPORT_OFF, exportAllowed } from "@/server/org-security";
import { getCurrentUser } from "@/server/session";
import { buildXlsxBuffer, xlsxDate, type XlsxCell } from "@/server/spreadsheet";
import { listViews, loadRows, requireView, WEEK_START, workspaceTimeZone } from "@/server/views";

/** A formula result as a plain value: numbers unformatted, dates ISO, people and pages by name, lists joined. */
function rawComputed(v: unknown): string | number {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return v.map(rawComputed).filter((x) => x !== "").join(", ");
  const o = v as Record<string, unknown>;
  if (typeof o.error === "string") return "";
  if (typeof o.start === "string") return o.end ? `${o.start}/${o.end}` : o.start;
  if (typeof o.name === "string") return o.name;
  if (typeof o.title === "string") return o.title;
  if (Array.isArray(o.runs)) return o.runs.map((r) => (r as { text?: string }).text ?? "").join("");
  return "";
}

/** A relation cell (attachLinks' LinkItem[]): the linked rows' titles, leaving out rows the exporter can't open. */
const linkedTitles = (v: unknown): string =>
  Array.isArray(v) ? (v as LinkItem[]).filter((x) => x && !x.restricted).map((x) => x.title).join(", ") : "";

const flat = (groups: ViewGroup[]): ViewGroup["rows"] => groups.flatMap((g) => (g.sub ? flat(g.sub) : g.rows));
/** Grouped by multi-select or person, a row sits in several groups: it is exported once, where it first appears. */
const once = (rows: ViewGroup["rows"]) => [...new Map(rows.map((r) => [r.id, r])).values()];
const fileName = (s: string) => (s.trim() || "Untitled").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").slice(0, 120);

export async function GET(request: Request, ctx: RouteContext<"/api/databases/[id]/export">) {
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const viewId = url.searchParams.get("view");
  const formatted = url.searchParams.get("values") === "formatted";
  const format = url.searchParams.get("format") === "xlsx" ? "xlsx" : "csv";
  try {
    if (!z.uuid().safeParse(id).success || (viewId && !z.uuid().safeParse(viewId).success)) throw new AppError("NOT_FOUND", "Not found");
    const user = await getCurrentUser();
    const table = await requireDownload(user, id);
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Not found");
    if (!(await exportAllowed(user))) throw new AppError("FORBIDDEN", EXPORT_OFF);
    await settleTable(table.id); // a column still being converted is finished first
    // 7.6 AC-25: columns hidden from this person are neither exported nor readable through the view's filters and sorts.
    const hidden = await hiddenPropIds(user, table.id);
    const [allProps, people] = await Promise.all([getProps(table.id) as Promise<Prop[]>, workspacePeople(user)]);
    const props = withoutHidden(allProps, hidden);
    let name = table.title || "Untitled";
    let spec;
    if (viewId) {
      const view = await requireView(user, viewId);
      if (view.databasePageId !== table.id) throw new AppError("NOT_FOUND", "Not found");
      spec = readViewSpec(view.spec, props);
      name = `${name} - ${view.name}`;
    } else spec = (await listViews(user, table.id, props))[0].spec;

    const now = new Date();
    const peopleMap = new Map(people.map((p) => [p.id, { name: p.name, email: "" }]));
    const stored = stripHidden(await loadRows(table.id), hidden);
    // 7.2.12: relation cells as linked rows (titles only for rows this user can open), as the table view loads them.
    const rowTitles = await attachLinks(user, props, stored);
    const rows = await withReadValues(user, table.id, stored, props, people, now);
    const vctx: ViewCtx = { me: user.id, databaseId: table.id, timeZone: await workspaceTimeZone(user.workspaceId), weekStart: WEEK_START, now, people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
    const shown = once(flat(applyView(rows, props, spec, vctx).groups));
    const cols = visibleProps(spec, props);
    // Created and edited times as the person sees them on screen: their own zone, else the workspace's.
    const pctx: PropCtx = { people: peopleMap, now, timeZone: resolveUserLocale(user.settings, { "workspace.timezone": vctx.timeZone }).timeZone };
    const cell = (r: (typeof shown)[number], p: Prop): unknown => {
      const v = valueOf(r, p);
      if (p.type === "relation") return linkedTitles(v);
      if (formatted) return textOf(p, v, pctx);
      if (p.type === "formula" || p.type === "rollup") return rawComputed(v);
      return v === null || v === undefined ? "" : REGISTRY[p.type].csvOut(p, v, pctx);
    };
    // M7: raw .xlsx cells keep their type (numbers, true/false, single dates); formatted ones are the shown text.
    const xlsxCell = (r: (typeof shown)[number], p: Prop): XlsxCell => {
      const v = valueOf(r, p);
      if (p.type === "relation") return linkedTitles(v);
      if (formatted) return textOf(p, v, pctx);
      if (p.type === "checkbox") return v === true;
      if (typeof v === "boolean" || (typeof v === "number" && p.type !== "duration")) return v;
      const point = p.type === "date" ? v : v && typeof v === "object" && !Array.isArray(v) && !(v as { end?: unknown }).end ? (v as { start?: unknown }).start : null;
      return xlsxDate(point) ?? (cell(r, p) as XlsxCell);
    };
    await db.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: table.id, action: "table.export", detail: { format, view: viewId, values: formatted ? "formatted" : "raw", rows: shown.length, columns: cols.length } });

    if (format === "xlsx") {
      const xlsxBytes = await buildXlsxBuffer(table.title || "Export", cols.map((p) => p.name), shown.map((r) => cols.map((p) => xlsxCell(r, p))));
      const file = `${fileName(name)}.xlsx`;
      return new Response(xlsxBytes as BodyInit, {
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${file.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file)}`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }

    const csv = toCsv([cols.map((p) => p.name), ...shown.map((r) => cols.map((p) => cell(r, p)))]);
    const file = `${fileName(name)}.csv`;
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${file.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.code === "NOT_FOUND" ? "This table doesn't exist or you can't open it." : e.message }, { status: e.code === "NOT_FOUND" ? 404 : 403 });
    throw e;
  }
}

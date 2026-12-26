import "server-only";
/*
 * The read behind a Reckon block. Same door as the table itself: requirePage, then getDatabase, which leaves out the columns
 * hidden from this person (AC-25) and everything worked out from them. So nothing reaches the report, not even in a total,
 * that the person couldn't open in the table. Nothing is saved, and no report is shared between two people.
 */
import { createHash } from "node:crypto";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { isClient } from "@/lib/access";
import { getDatabase } from "@/server/databases";
import { db, schema } from "@/server/db";
import { AppError, pageAccess, requirePage } from "@/server/pages";
import type { CurrentUser } from "@/server/session";
import { workspaceTimeZone } from "@/server/views";
import type { MappingOverrides, ReckonReport, SheetChange, SheetInput } from "./contract";
import type { ReckonAnswer } from "./answer";
import { reckonEngine, type ReckonEngine } from "./engine/server";
import { knownOverrides, toSheet } from "./sheet";

const { pages, statusTransitions } = schema;
/** ponytail: the report is worked out inside the request; past this it takes seconds, so it would need a worker. */
export const MAX_ROWS = 10_000;

/** The table as this person may see it, or why there is no report. */
export async function readSheet(user: CurrentUser, tableId: string, corrected: MappingOverrides, now = new Date()): Promise<SheetInput | Exclude<ReckonAnswer["state"], "ready">> {
  if (isClient(user)) return "hidden"; // Aman, 26 Dec 2026: guests don't see the report
  if (!z.uuid().safeParse(tableId).success) return "unavailable";
  let table;
  try {
    table = await requirePage(user, tableId, "view");
  } catch (e) {
    if (e instanceof AppError) return "unavailable"; // PBS doesn't tell "no such table" from "not shared with you"; neither does this
    throw e;
  }
  if (table.kind !== "database" || table.deletedAt) return "unavailable";
  const [{ n }] = await db.select({ n: count() }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt)));
  if (n > MAX_ROWS) return "too_big";
  const [{ props, rows, people }, access, timeZone] = await Promise.all([getDatabase(user, table), pageAccess(user, table.id), workspaceTimeZone(user.workspaceId)]);
  const statuses = props.filter((p) => p.type === "status").map((p) => p.id); // `props` holds only the columns this person sees
  const moves = statuses.length
    ? await db
        .select({ rowId: statusTransitions.pageId, columnId: statusTransitions.propId, from: statusTransitions.fromOption, to: statusTransitions.toOption, at: statusTransitions.at, by: statusTransitions.by })
        .from(statusTransitions)
        .innerJoin(pages, eq(pages.id, statusTransitions.pageId))
        .where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt), inArray(statusTransitions.propId, statuses)))
        .orderBy(asc(statusTransitions.at))
    : [];
  return toSheet({
    id: table.id,
    title: table.title,
    props,
    rows,
    people,
    changes: moves.map((m): SheetChange => ({ ...m, at: m.at.toISOString() })),
    now: now.toISOString(),
    timeZone,
    overrides: knownOverrides(corrected, props),
    // Numbers about other people by name are for whoever manages the table (Full access).
    viewer: { role: access?.level === "full" ? "lead" : "member", personId: user.id },
  });
}

/** Reports already worked out, newest last. The key holds everything the report is made from, the viewer included, so two people never share one. */
const kept = new Map<string, ReckonReport | Promise<ReckonReport>>();
const KEPT = 50;
async function reportOf(sheet: SheetInput, engine: ReckonEngine): Promise<ReckonReport> {
  const key = createHash("sha256").update(JSON.stringify({ ...sheet, now: sheet.now.slice(0, 13) })).digest("base64"); // at most an hour old
  const report = kept.get(key) ?? engine.buildReport(sheet);
  kept.delete(key);
  kept.set(key, report);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  try {
    return await report;
  } catch (e) {
    kept.delete(key);
    throw e;
  }
}

export async function reckonAnswer(user: CurrentUser, tableId: string, corrected: MappingOverrides, engine: ReckonEngine | null = reckonEngine): Promise<ReckonAnswer> {
  if (!engine) return { state: "hidden" };
  const sheet = await readSheet(user, tableId, corrected);
  if (typeof sheet === "string") return { state: sheet };
  return { state: "ready", title: sheet.title, columns: sheet.columns, report: await reportOf(sheet, engine) };
}

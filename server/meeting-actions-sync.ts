/*
 * 7.3 notes page to Action items tab: after the collab server stores a meeting's page, an action item whose check box
 * differs from the stored done state takes the box's value, and its other box (Next steps / Full notes) follows.
 * The tab's own tick writes the database first and then the page (summary.ts setActionDone), so the two agree by the
 * time a store runs. Only meeting pages have items; other pages cost one walk of the doc and no query.
 */
import type postgres from "postgres";
import type * as Y from "yjs";
import { actionBoxes, isChecked, setChecks } from "../src/lib/meetings/action-blocks";

export async function syncActionDone(sql: postgres.Sql, pageId: string, doc: Y.Doc) {
  const boxes = actionBoxes(doc);
  if (!boxes.size) return 0;
  const rows = await sql`select id, done_at is not null as done from meeting_action_items where meeting_id = ${pageId} and id = any(${[...boxes.keys()]}::uuid[])`;
  const fix = new Map<string, boolean>();
  let changed = 0;
  for (const r of rows) {
    const states = boxes.get(r.id as string)!.map(isChecked);
    const now = states.find((s) => s !== r.done) ?? (r.done as boolean); // a box that differs is the person's new value
    if (now !== r.done) {
      await sql`update meeting_action_items set done_at = ${now ? sql`now()` : null}, done_by = null, updated_at = now() where id = ${r.id}`;
      changed++;
    }
    if (states.some((s) => s !== now)) fix.set(r.id as string, now);
  }
  if (fix.size) setChecks(doc, fix);
  return changed;
}

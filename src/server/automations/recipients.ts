/* 7.9 AU-3 who may be told. Loaded by the collab process: no "server-only" import. */
import type { OrgRole } from "../../lib/org";
import type { RowEvent } from "./events";
import type { AlertRule } from "./rules";

/** The rule, or a workflow's notify step: `id` is the rule whose mutes apply (null: a workflow, no mutes). */
export type RecipientRule = Pick<AlertRule, "workspaceId" | "tableId" | "scope" | "createdBy" | "recipients" | "filter" | "triggerKind" | "triggerConfig"> & { id: string | null };
/** The row an alert is about. A RowEvent is one; a date rule builds it with before null. */
export type AlertSubject = Pick<RowEvent, "workspaceId" | "tableId" | "rowId" | "before" | "after" | "actorId">;
export type Recipient = { userId: string; role: OrgRole; /** 7.6 client rules apply. */ isClient: boolean;
  /**
   * A client: the union of the fieldIds of the live shares that contain this row. Only these may reach the message, the title
   * included. Null for everyone else.
   */
  fieldIds: string[] | null;
};

/**
 * The people to tell, each once: active members of the organisation who can open the row now, without those who muted the rule.
 * A client only for a row in a live view share that matches their company. A view filter using "me" or "my company" is judged per
 * person. A personal rule: its creator only.
 * Row membership applies the view filter, extra filter, strict conditions and company mode, through a pure module shared with
 * client-views.ts (no behaviour change there).
 */
export async function resolveRecipients(rule: RecipientRule, subject: AlertSubject): Promise<Recipient[]> {
  void [rule, subject];
  throw new Error("not built");
}

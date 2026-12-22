/* 7.9 AU-1, AU-6 sends one alert to the people resolveRecipients kept. Loaded by the collab process: no "server-only" import. */
import type { Channel, SlackTarget } from "../../lib/automations/types";
import type { AlertSubject, Recipient } from "./recipients";

export type AlertMessage = {
  workspaceId: string;
  /** The rule's (or workflow's) name. Push carries this and the row title only. */
  name: string;
  subject: AlertSubject;
  channels: Channel[];
  slackTarget: SlackTarget | null;
  /** {row.title} and {field:Name}; filled per person from the fields they may see. */
  template: string | null;
  /** Unique per firing (rule or step id, row, fire key): the notification sourceId comes from it, so a retry tells nobody twice. */
  key: string;
  /** A retry of a firing: Slack was already told (alert_rule_fires.slack_told). The caller leaves out people already in `told`. */
  skipSlack?: boolean;
  /** Called as each person, and Slack, is done, so the firing records it at once. */
  onTold?: (userId: string) => Promise<void>;
  onSlack?: () => Promise<void>;
};

/**
 * Builds the text per person (hidden fields removed), hands inbox, push and email to notify() (event alert.fired), and posts to
 * Slack. No Slack account or not connected: the inbox instead, said in `note`. `told`: how many people got it.
 * A client gets only their fieldIds. A Slack channel sees only fields visible to Member, Guest and the creator, and only rows the
 * creator can open.
 */
export async function deliverAlert(message: AlertMessage, recipients: Recipient[]): Promise<{ told: number; note: string | null }> {
  void [message, recipients];
  throw new Error("not built");
}

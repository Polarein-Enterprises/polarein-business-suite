/*
 * 7.8 GP-4/GP-5: every table in schema.ts, classified. manifest.test.ts fails when the schema gains a table, or a
 * secret-looking column, that is not listed here.
 *
 * MANIFEST is in restore order (parents first); purge runs it backwards. `defer` columns point at a row that comes
 * later (or in the same table): insert them null and update them once all rows are in; a purge nulls them first.
 * Names are the database names.
 */
import { getTableName, is, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/server/db/schema";

export type TableRule = {
  table: string;
  /** How a row belongs to a workspace: its own column, or a parent table's id. "global": installation-wide, never exported or purged. */
  scope: { column: string } | { column: string; parent: string } | "global";
  /** Why the whole table is never exported. Absent: exported. */
  excluded?: string;
  /** Columns holding secrets or tokens, never exported, with the reason. */
  secret?: Record<string, string>;
  /** Columns whose name looks like a secret but which are safe to export. */
  plain?: string[];
  /** Columns not exported because they point at an excluded table. */
  drop?: Record<string, string>;
  /** Omitted NOT NULL unique columns: import must fill each with a new random value. */
  regenerate?: string[];
  /** A jsonb key removed only when its value starts with `prefix` (a link that carries a token), with the reason. */
  linkTokens?: { column: string; key: string; prefix: string; why: string };
  /** Keys removed from a jsonb column (dot path), with the reason. */
  redact?: Record<string, Record<string, string>>;
  defer?: string[];
  /** uuid[] (or polymorphic) columns holding user ids, beyond the foreign keys to users. */
  userArrays?: string[];
  /** jsonb or Yjs columns that may hold user ids somewhere inside (person values, mentions, filters). */
  userJson?: string[];
};

type Extra = Omit<TableRule, "table" | "scope">;
const ws = (table: string, extra: Extra = {}): TableRule => ({ table, scope: { column: "workspace_id" }, ...extra });
const via = (table: string, column: string, parent: string, extra: Extra = {}): TableRule => ({ table, scope: { column, parent }, ...extra });
const global = (table: string, excluded: string, extra: Extra = {}): TableRule => ({ table, scope: "global", excluded, ...extra });

export const MANIFEST: TableRule[] = [
  { table: "workspaces", scope: { column: "id" }, redact: { settings: { "email.smtp.pass": "sealed SMTP password" } }, userJson: ["settings"] },
  ws("org_roles"),
  ws("users", { defer: ["client_company_id"], userJson: ["settings"] }),
  ws("client_companies"),
  ws("teams"),
  via("team_members", "team_id", "teams"),
  ws("teamspaces", { defer: ["progress_table"] }),
  via("teamspace_resources", "teamspace_id", "teamspaces"),
  via("teamspace_members", "teamspace_id", "teamspaces"),
  via("teamspace_join_requests", "teamspace_id", "teamspaces"),
  ws("pages", { defer: ["parent_id"], userJson: ["props", "computed", "page_options"] }),
  via("page_docs", "page_id", "pages", { userJson: ["state"] }),
  via("favorites", "page_id", "pages"),
  ws("drive_file_links"),
  ws("files", { plain: ["storage_key"] }),
  ws("removed_files", { excluded: "files of deleted pages, gone after 7 days", plain: ["storage_key"] }),
  ws("drive_link_pages"),
  ws("drive_folder_mappings"),
  ws("google_created_files"),
  via("drive_access_requests", "link_id", "drive_file_links"),
  ws("file_moves", { excluded: "job queue: a restored row would move files again", plain: ["source_storage_key"] }),
  ws("workspace_options"),
  via("database_props", "database_page_id", "pages", { userJson: ["options", "config"] }),
  via("database_views", "database_page_id", "pages", { userJson: ["spec"] }),
  ws("view_shares"),
  via("client_view_scopes", "view_share_id", "view_shares", { userJson: ["extra_filter"] }),
  ws("db_templates", { userJson: ["definition"] }),
  via("table_versions", "database_page_id", "pages", { userJson: ["snapshot"] }),
  via("page_versions", "page_id", "pages", { userArrays: ["editor_ids"], userJson: ["state"] }),
  ws("page_templates", { userJson: ["content"] }),
  ws("saved_components", { userJson: ["blocks"] }),
  via("row_templates", "database_page_id", "pages", { userJson: ["defaults"] }),
  via("database_forms", "database_page_id", "pages", {
    secret: { token: "anyone holding it can open and submit the form" },
    regenerate: ["token"],
    userArrays: ["notify_user_ids", "chosen_user_ids"],
    userJson: ["fields"],
  }),
  via("form_submissions", "form_id", "database_forms", { plain: ["ip_hash"] }),
  ws("recurrences", { userJson: ["schedule"] }),
  via("recurrence_runs", "recurrence_id", "recurrences"),
  via("row_links", "from_row_id", "pages"),
  via("object_links", "from_row_id", "pages"),
  via("status_transitions", "page_id", "pages"),
  via("page_origins", "page_id", "pages"),
  via("row_person_state", "page_id", "pages", { userArrays: ["user_ids"] }),
  ws("notifications", {
    plain: ["group_key"],
    userJson: ["params", "detail"],
    linkTokens: { column: "detail", key: "href", prefix: "/f/", why: "a form's link token (server/forms-opening.ts)" },
  }),
  ws("reminders"),
  via("page_views", "page_id", "pages"),
  via("page_stats", "page_id", "pages"),
  via("page_person_stats", "page_id", "pages"),
  ws("follows"),
  ws("proof_assets"),
  via("proof_versions", "asset_id", "proof_assets"),
  via("proof_pins", "version_id", "proof_versions"),
  via("proof_comments", "pin_id", "proof_pins"),
  via("page_shares", "page_id", "pages"),
  via("share_links", "page_id", "pages", { secret: { token: "public link: anyone holding it can open the page" }, regenerate: ["token"] }),
  via("page_access_requests", "page_id", "pages"),
  via("share_link_redemptions", "link_id", "share_links"),
  ws("audit_log", { userArrays: ["target_id"], userJson: ["detail"] }),
  ws("outbox", { excluded: "sent mail bodies, which can carry sign-in links" }),

  /* Meetings */
  ws("meeting_task_targets", { userJson: ["field_map"] }),
  ws("meeting_templates", { userArrays: ["default_attendee_ids"] }),
  ws("meetings", { userJson: ["options", "template_snapshot"] }),
  via("meeting_attendees", "meeting_id", "meetings"),
  via("meeting_notes", "meeting_id", "meetings", { userJson: ["content", "enhanced_content"] }),
  via("recordings", "meeting_id", "meetings"),
  via("recording_chunks", "recording_id", "recordings", { plain: ["storage_key", "sha256"] }),
  via("recording_gaps", "recording_id", "recordings"),
  via("transcripts", "meeting_id", "meetings"),
  via("transcript_segments", "transcript_id", "transcripts"),
  via("meeting_summaries", "meeting_id", "meetings", { plain: ["input_hash"] }),
  via("meeting_action_items", "meeting_id", "meetings"),
  via("teamspace_task_tables", "teamspace_id", "teamspaces", { userJson: ["field_map"] }),
  via("meeting_share_scopes", "meeting_id", "meetings"),

  /* Connections, credentials and calendar */
  ws("voice_profiles", { excluded: "biometric voice data", secret: { embedding: "sealed voice print" }, plain: ["sample_key"] }),
  ws("integration_credentials", { excluded: "the workspace's keys and app credentials", secret: { secret_sealed: "sealed key", secret_hint: "part of the key" } }),
  ws("user_connections", { excluded: "people's OAuth grants", secret: { access_sealed: "sealed access token", refresh_sealed: "sealed refresh token" } }),
  via("drive_access_cache", "connection_id", "user_connections", { excluded: "cache" }),
  ws("google_calendars", {
    excluded: "cache of Google, tied to an OAuth grant",
    secret: { sync_token: "Google sync token", watch_channel_id: "Google webhook channel", watch_resource_id: "Google webhook resource" },
    plain: ["watch_expires_at"],
  }),
  ws("calendar_events", { excluded: "cache of Google events" }),
  ws("calendar_push_calendars", { drop: { owner_connection_id: "points at an OAuth grant" } }),
  ws("calendar_sources"),
  via("calendar_push_items", "source_id", "calendar_sources", { plain: ["payload_hash"] }),
  ws("calendar_prefs", { drop: { default_event_calendar_id: "points at the Google cache" } }),
  ws("calendar_working_hours"),

  /* Search, notifications and API */
  ws("search_documents", { excluded: "search index, rebuilt from the content" }),
  ws("search_index_state", { excluded: "search index state" }),
  via("notification_preferences", "user_id", "users"),
  ws("push_subscriptions", { excluded: "one browser's push keys", secret: { endpoint: "push address", p256dh: "push key", auth_sealed: "sealed push secret" } }),
  ws("platform_settings", { plain: ["default_token_expiry_days"] }),
  ws("api_tokens", { excluded: "API credentials", secret: { token_hash: "token hash" }, plain: ["token_prefix"] }),
  via("api_token_scopes", "token_id", "api_tokens", { excluded: "belongs to API tokens", plain: ["token_id"] }),
  ws("mcp_grants", {
    excluded: "OAuth grants",
    secret: { code_hash: "code hash", code_challenge: "PKCE challenge", access_hash: "token hash", refresh_hash: "token hash", prev_refresh_hash: "token hash" },
  }),
  ws("oauth_consents", { excluded: "pending OAuth authorisations", secret: { code_challenge: "PKCE challenge", state: "OAuth state" } }),
  ws("api_call_log", { drop: { token_id: "points at an API token", grant_id: "points at an OAuth grant" }, plain: ["idempotency_key"] }),
  via("api_idempotency", "token_id", "api_tokens", { excluded: "replay cache", plain: ["token_id", "key"] }),

  /* 7.8 */
  ws("invitations", { secret: { token_hash: "invitation link hash" }, regenerate: ["token_hash"] }),
  via("invitation_teamspaces", "invitation_id", "invitations"),
  via("onboarding_state", "user_id", "users"),
  ws("workspace_exports", { excluded: "the export jobs themselves", secret: { token_hash: "download token hash" } }),

  /* 7.9 */
  ws("alert_rules", { userJson: ["trigger_config", "filter", "recipients"], plain: ["template_key"] }),
  ws("alert_rule_fires", { plain: ["fire_key"], drop: { subject: "row content held only until the alert is delivered" } }),
  ws("alert_rule_mutes"),
  ws("connections", {
    secret: { token_hash: "address or agent token hash" },
    drop: { external_id: "names the outside account: a restored connection is connected again" },
    plain: ["connector_key"],
    userJson: ["config", "reach"],
  }),
  ws("connection_secrets", { excluded: "the outside services' tokens and signing secrets", secret: { sealed: "sealed tokens" } }),
  ws("webhook_endpoints", { secret: { token_hash: "address token hash", sealed_secret: "sealed signing secret" } }),
  ws("connector_events", { plain: ["endpoint_id"], secret: { work: "a sealed incoming call or message, not yet worked on" } }),
  ws("webhook_deliveries", { excluded: "delivery queue: a restored row would send again", plain: ["endpoint_id"] }),
  ws("workflows", { defer: ["published_version_id"], plain: ["trigger_kind"], userJson: ["draft", "trigger_config"] }),
  ws("workflow_versions", { userJson: ["graph"] }),
  ws("workflow_runs", { plain: ["trigger_key"], userJson: ["context"] }),
  ws("workflow_steps", { userJson: ["input", "output"] }),
  ws("outbox_events", { excluded: "event queue: a restored event would alert again" }),
  ws("row_change_log"),
  ws("table_work_values", { userJson: ["was", "becomes"] }),
  ws("view_indexes", { excluded: "which columns large tables are filtered by: made again by use" }),

  /* Installation-wide */
  global("sessions", "signed-in browsers", { secret: { id: "hash of the session cookie" } }),
  global("login_tokens", "one-time sign-in links", { secret: { id: "hash of the sign-in token" } }),
  global("form_rate_limits", "rate limits"),
  global("mcp_oauth_clients", "apps registered with this server"),
  global("meeting_jobs", "job queue with no workspace column", { plain: ["dedupe_key"] }),
  global("setup_state", "this installation's setup", { secret: { setup_token_hash: "setup token hash" }, plain: ["token_failures"] }),
  global("service_heartbeats", "process health"),
  global("schema_migrations", "migrations run on this database"),
];

/** 7.9 tables: their grants and policies are in the 7.9 migrations (7.9-automations.sql, 7.9-tables.sql), so scripts/make-rls.ts leaves them out of 7.8-rls.sql. */
export const AUTOMATION_TABLES = new Set([
  "alert_rules", "alert_rule_fires", "alert_rule_mutes", "connections", "connection_secrets", "webhook_endpoints", "connector_events",
  "webhook_deliveries", "workflows", "workflow_versions", "workflow_runs", "workflow_steps", "outbox_events", "row_change_log", "table_work_values", "view_indexes", "removed_files",
]);

/** A column name that has to be listed under `secret` or `plain`. */
export const SECRET_NAME = /token(?!s)|secret|passw|sealed|hash|sha\d|p256dh|^auth|endpoint|embedding|credential|cookie|challenge|verifier|salt|nonce|otp|^watch_|api_?key|private|(^|_)key$/;

const rules = new Map(MANIFEST.map((r) => [r.table, r]));
export function ruleFor(table: string): TableRule {
  const rule = rules.get(table);
  if (!rule) throw new Error(`Table "${table}" is not classified in the export manifest.`);
  return rule;
}

export const exportedTables = () => MANIFEST.filter((r) => !r.excluded);
/** Every workspace-owned table, children first. Includes the ones that are never exported. */
export const purgeOrder = () => MANIFEST.filter((r) => r.scope !== "global").reverse();

export const schemaTables = () => new Map((Object.values(schema) as unknown[]).filter((v): v is PgTable => is(v, PgTable)).map((t) => [getTableName(t), getTableConfig(t)]));

/** `where` condition selecting one workspace's rows of a table. */
export function scopeWhere(table: string, workspaceId: string): SQL {
  const { scope } = ruleFor(table);
  if (scope === "global") throw new Error(`Table "${table}" does not belong to a workspace.`);
  const column = sql.identifier(scope.column);
  return "parent" in scope ? sql`${column} in (select id from ${sql.identifier(scope.parent)} where ${scopeWhere(scope.parent, workspaceId)})` : sql`${column} = ${workspaceId}`;
}

/** Columns holding user ids, for import remapping: foreign keys to users plus the listed arrays. JSON ones are in `userJson`. */
export function userColumns(table: string): string[] {
  const config = schemaTables().get(table)!;
  const fks = config.foreignKeys.map((fk) => fk.reference()).filter((r) => getTableName(r.foreignTable) === "users").flatMap((r) => r.columns.map((c) => c.name));
  return [...new Set([...fks, ...(ruleFor(table).userArrays ?? [])])];
}

/** A row (keyed by database column names) as it may leave the server. Throws for an excluded table. */
export function scrub(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const rule = ruleFor(table);
  if (rule.excluded) throw new Error(`Table "${table}" is never exported.`);
  const out = { ...row };
  for (const column of Object.keys({ ...rule.secret, ...rule.drop })) delete out[column];
  for (const [column, paths] of Object.entries(rule.redact ?? {})) {
    const value = structuredClone(out[column]);
    for (const path of Object.keys(paths)) {
      const keys = path.split(".");
      const last = keys.pop()!;
      let at = value as Record<string, unknown> | undefined;
      for (const key of keys) at = at?.[key] as Record<string, unknown> | undefined;
      if (at) delete at[last];
    }
    out[column] = value;
  }
  const link = rule.linkTokens;
  const held = link && (out[link.column] as Record<string, unknown> | null | undefined);
  if (held && String(held[link.key] ?? "").startsWith(link.prefix)) {
    const { [link.key]: _, ...rest } = held;
    out[link.column] = rest;
  }
  return out;
}

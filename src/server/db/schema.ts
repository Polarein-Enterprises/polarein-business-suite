/*
 * 7.1 Workspace and pages: the first slice of the data model (v2 spec, 7.1.md).
 * Tenancy is deferred (PBS review meeting, 14 Dec), so there is one seeded workspace and no RLS yet,
 * but every workspace-owned table already carries workspace_id so 7.0 can add RLS without a rewrite.
 * Not yet here: blocks (derived copy for search), versions, tags, comments, mentions, templates.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  real,
  smallint,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { PropOption, PropType } from "@/lib/db-props";
import type { Definition } from "@/lib/db-templates";
import type { HeroPos, PageOptions } from "@/lib/page-options";
import type { TemplatePage } from "@/lib/page-templates";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const bytea = customType<{ data: Uint8Array }>({ dataType: () => "bytea" });
/** Fractional sort key (fractional-indexing); compared byte-wise so keys sort the same everywhere. */
const sortKey = (name: string) => text(name).notNull().$type<string>();

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text("name").notNull(),
  createdAt: createdAt(),
  /** Workspace settings, flat keys (Settings ▸ Workspace). "email": delivery setup (src/server/mailer.ts), its SMTP password encrypted. */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  /** Set by Delete organisation (an owner): hidden from members at once, cancellable by an owner for 7 days, then purged by scripts/purge-workspaces.ts. */
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  /** 7.8 GP-4: purge due time, set only by a delete made after 7.8. Null is never purged. */
  purgeAfter: timestamp("purge_after", { withTimezone: true }),
});

/** Organisation (workspace) roles, Settings ▸ Organisation (src/lib/org.ts). Owners and admins manage the organisation. */
export const workspaceRole = pgEnum("workspace_role", ["owner", "admin", "member", "guest"]);

/** A person in one workspace (7.0/7.6 tenancy): the same email has one row per workspace it belongs to. */
export const users = pgTable("users", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  email: text("email").notNull(),
  name: text("name").notNull(),
  /** Job title, e.g. "CTO". Not a permission: the workspace role is `role`. */
  jobTitle: text("job_title"),
  employeeId: text("employee_id"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  /** Per-person preferences, flat keys like settings.json (src/lib/appearance.ts). */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  role: workspaceRole("role").notNull().default("member"),
  /** Removed from the organisation (also inactive): hidden from Members and People; their pages stay. Re-inviting clears it. */
  removedAt: timestamp("removed_at", { withTimezone: true }),
  /** 7.6 AC-23: a guest with a company is a client (isClient). Null = today. */
  clientCompanyId: uuid("client_company_id").references((): AnyPgColumn => clientCompanies.id, { onDelete: "set null" }),
  /** 7.6 AC-20: a custom role for a member (adds capabilities only). */
  customRoleId: uuid("custom_role_id").references((): AnyPgColumn => orgRoles.id, { onDelete: "set null" }),
},(t) => [uniqueIndex("users_workspace_email").on(t.workspaceId, t.email), index("users_email").on(t.email)]);

export const teamspaceVisibility = pgEnum("teamspace_visibility", ["open", "closed", "private"]);
/** Notion's teamspace roles (src/lib/teamspace-roles.ts). */
export const teamspaceRole = pgEnum("teamspace_role", ["owner", "member", "viewer", "guest"]);
export const teamspaceStatus = pgEnum("teamspace_status", ["planning", "active", "on_hold", "done"]);

export const pageLevel = pgEnum("page_level", ["view", "comment", "edit", "full"]);

export const teamspaces = pgTable("teamspaces", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  name: text("name").notNull(),
  iconEmoji: text("icon_emoji"),
  visibility: teamspaceVisibility("visibility").notNull().default("open"),
  /** Overview details, shown on /t/[id]. */
  description: text("description"),
  client: text("client"),
  project: text("project"),
  scope: text("scope"),
  status: teamspaceStatus("status").notNull().default("active"),
  /** Percent done, entered by hand until tasks (7.2) can drive it. */
  progress: integer("progress"),
  startDate: date("start_date"),
  targetDate: date("target_date"),
  /** Reckon project id. When set, progress comes live from Reckon (src/server/reckon.ts) and `progress` is ignored. */
  reckonProject: text("reckon_project"),
  /** 7.6 AC-3: default level for members of the teamspace; null = today. */
  memberLevel: pageLevel("member_level"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /** Per-teamspace switch for the progress bar and %. */
  showProgress: boolean("show_progress").notNull().default(false),
  /** Header cover, same values as pages.cover_url (src/lib/page-options.ts). */
  coverUrl: text("cover_url"),
  coverPosition: integer("cover_position").notNull().default(50),
  /** The logo, name and meta line placed on the cover (HeroPos in src/lib/page-options.ts); null: below it. */
  coverTitlePos: jsonb("cover_title_pos").$type<HeroPos | null>(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  /** Uploaded icon, "/api/files/<uuid>". Wins over icon_emoji (src/lib/teamspace-icon.ts). */
  iconUrl: text("icon_url"),
  /** Progress source "From a table": a table (pages.kind 'database') in this teamspace. Wins over reckon_project and progress (src/server/teamspace-progress.ts). */
  progressTable: uuid("progress_table").references((): AnyPgColumn => pages.id, { onDelete: "set null" }),
  /** Default teamspace (Settings ▸ Organisation ▸ Teamspaces): new and reactivated members join it. Always open. */
  isDefault: boolean("is_default").notNull().default(false),
  /** Copy of the teamspace's drive_folder_mappings row (7.5 GW-5), written in the same transaction. */
  defaultDriveFolderId: text("default_drive_folder_id"),
  defaultDriveFolderName: text("default_drive_folder_name"),
}, (t) => [check("teamspaces_progress", sql`${t.progress} between 0 and 100`)]);

/** Links a teamspace keeps on its overview (specs, drives, boards). */
export const teamspaceResources = pgTable(
  "teamspace_resources",
  {
    id: id(),
    teamspaceId: uuid("teamspace_id").notNull().references(() => teamspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    url: text("url").notNull(),
    position: sortKey("position"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("teamspace_resources_order").on(t.teamspaceId, t.position)],
);

export const teamspaceMembers = pgTable(
  "teamspace_members",
  {
    teamspaceId: uuid("teamspace_id").notNull().references(() => teamspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id),
    role: teamspaceRole("role").notNull().default("member"),
    sidebarPosition: sortKey("sidebar_position"),
    isCollapsed: boolean("is_collapsed").notNull().default(false),
    createdAt: createdAt(),
    /** Role in this project, e.g. "Lead designer" or "SPOC". Free text, not a permission. */
    title: text("title"),
  },
  (t) => [primaryKey({ columns: [t.teamspaceId, t.userId] }), check("teamspace_members_title", sql`char_length(${t.title}) <= 60`)],
);

/**
 * A page lives in a teamspace, or in one person's My pages (teamspace_id null, owner_id set).
 * Trash: deleted_at on the page and every live descendant, all pointing at the same trash_root_id.
 */
export const pages = pgTable(
  "pages",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id),
    ownerId: uuid("owner_id").references(() => users.id),
    parentId: uuid("parent_id").references((): AnyPgColumn => pages.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    iconEmoji: text("icon_emoji"),
    position: sortKey("position"),
    lastEditedBy: uuid("last_edited_by").references(() => users.id),
    lastEditedAt: timestamp("last_edited_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id),
    trashRootId: uuid("trash_root_id"),
    /** 7.2: a database is a page whose children are its rows (database_props holds its columns); synced holds shared synced blocks. */
    kind: text("kind").notNull().default("page").$type<"page" | "database" | "synced" | "dashboard" | "meeting">(),
    /** 7.2: a row's cell values keyed by database_props.id (see src/lib/db-props.ts for each type's shape). */
    props: jsonb("props").$type<Record<string, unknown>>(),
    /** Notion-style page options, sparse (src/lib/page-options.ts): unset keys fall back to the person's defaults in Settings. */
    pageOptions: jsonb("page_options").$type<PageOptions>().notNull().default({}),
    /** WS-15 cover: "/api/files/<uuid>" or "gallery:<id>" (src/lib/page-options.ts). */
    coverUrl: text("cover_url"),
    /** Vertical focus of the cover image, 0 (top) to 100 (bottom). */
    coverPosition: integer("cover_position").notNull().default(50),
    /** 7.6 "stop inheriting": parent shares and the teamspace role stop applying here (src/lib/access.ts). */
    accessRestricted: boolean("access_restricted").notNull().default(false),
    /** 7.1 Google-style sharing: editors may share (src/lib/access.ts canShare); viewers and commenters may export, print and copy; owner after a transfer (teamspace pages). */
    editorsCanShare: boolean("editors_can_share").notNull().default(false),
    viewersCanDownload: boolean("viewers_can_download").notNull().default(true),
    pageOwnerId: uuid("page_owner_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    /* 1D: table engine (workspace-plan §3.7) */
    /** A row's stored formula/rollup results keyed by database_props.id (src/server/table-engine.ts). Volatile formulas are not stored. */
    computed: jsonb("computed").$type<Record<string, unknown>>(),
    /** A row's number within its table (unique ID property, "PAY-7"); assigned on insert. */
    rowNumber: integer("row_number"),
    // Tables only: the last row number handed out, so numbers are never reused (table-engine.ts nextRowNumbers).
    rowCounter: integer("row_counter"),
    /* end 1D */
    /* 4C: page verification (src/components/page-tools/Verify.tsx); verified_until null means no expiry */
    verifiedBy: uuid("verified_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    verifiedUntil: timestamp("verified_until", { withTimezone: true }),
    /* end 4C */
  },
  (t) => [
    check("pages_home", sql`${t.teamspaceId} is not null or ${t.ownerId} is not null`),
    check("pages_not_own_parent", sql`${t.parentId} is distinct from ${t.id}`),
    index("pages_siblings").on(t.teamspaceId, t.ownerId, t.parentId, t.position),
    index("pages_parent").on(t.parentId),
    index("pages_trash_root").on(t.trashRootId),
    // What the search index loop asks every few seconds: pages touched since its last pass.
    index("pages_touched").on(sql`greatest(${t.updatedAt}, ${t.lastEditedAt})`),
    // Whole-organisation reads (sidebar, search, pickers) and the big-table work queue (table-work.ts).
    index("pages_workspace").on(t.workspaceId).where(sql`${t.deletedAt} is null`),
    index("pages_pending").on(t.workspaceId).where(sql`${t.pageOptions} ? 'pending'`),
    index("pages_recent").on(t.workspaceId, t.lastEditedAt.desc().nullsFirst()).where(sql`${t.deletedAt} is null`),
    index("pages_tables").on(t.workspaceId, t.id).where(sql`${t.kind} = 'database'`),
    /* 1D: table engine */
    uniqueIndex("pages_row_number").on(t.parentId, t.rowNumber),
    index("pages_rows").on(t.parentId, t.position).where(sql`${t.deletedAt} is null`),
    index("pages_rows_c").on(t.parentId, sql`${t.position} collate "C"`).where(sql`${t.deletedAt} is null`),
    /* end 1D */
  ],
);

/** Page body: one Yjs document per page, the source of truth (v2 spec, DR-3). Written by server/collab.ts. */
export const pageDocs = pgTable("page_docs", {
  pageId: uuid("page_id").primaryKey().references(() => pages.id, { onDelete: "cascade" }),
  state: bytea("state").notNull(),
  updatedAt: updatedAt(),
}, (t) => [index("page_docs_updated").on(t.updatedAt)]);

export const favorites = pgTable(
  "favorites",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    position: sortKey("position"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.pageId] })],
);

/**
 * WS-6 uploads: images and files placed in pages. The bytes live on disk under storage_key (src/server/files.ts).
 * page_id is null for files not tied to a page, or once the page is deleted for good.
 */
export const files = pgTable("files", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  /** Null for Drive-stored files (storage 'drive'); an app file always has it. */
  storageKey: text("storage_key"),
  /** 7.5 GW-11: 'app' bytes on disk, 'drive' bytes in Google Drive (drive_file_id set). */
  storage: text("storage").notNull().default("app").$type<"app" | "drive">(),
  driveFileId: text("drive_file_id"),
  driveLinkId: uuid("drive_link_id").references((): AnyPgColumn => driveFileLinks.id, { onDelete: "set null" }),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("files_page").on(t.pageId)]);

/** Files removed with their page: the bytes stay 7 days, and what it takes to give the file back (src/server/file-rows.ts). */
export const removedFiles = pgTable("removed_files", {
  fileId: uuid("file_id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  /** The page it was on; not a foreign key, the page is deleted. */
  pageId: uuid("page_id"),
  /** Who could open that page when it was deleted: a row kept without a page opens for them only. */
  viewers: uuid("viewers").array(),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  /** As on files: a Drive file has no bytes here (storageKey null). */
  storage: text("storage").notNull().default("app").$type<"app" | "drive">(),
  storageKey: text("storage_key"),
  driveFileId: text("drive_file_id"),
  driveLinkId: uuid("drive_link_id"),
  createdBy: uuid("created_by").notNull(),
  fileCreatedAt: timestamp("file_created_at", { withTimezone: true }).notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("removed_files_ws").on(t.workspaceId, t.removedAt), index("removed_files_key").on(t.storageKey)]);

/* 7.2 Databases ------------------------------------------------------ */

/** A database's columns. The "title" column is the row page's own title; every other value lives in pages.props. */
export const databaseProps = pgTable(
  "database_props",
  {
    id: id(),
    databasePageId: uuid("database_page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull().$type<PropType>(),
    /** Choices for select, multi_select and status: [{ id, name, color }]. */
    options: jsonb("options").$type<PropOption[]>().notNull().default([]),
    position: sortKey("position"),
    createdAt: createdAt(),
    /* 1D: table engine (workspace-plan §3.7) */
    /** Per-type settings (PropConfig in src/lib/props/types.ts): number format, date format, formula text/ast/deps… */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    description: text("description"),
    /* end 1D */
    /** 7.6 AC-25: roles that never see this column ('guest', 'member'); owners and admins are never hidden. */
    hiddenFrom: text("hidden_from").array().notNull().default(sql`'{}'::text[]`).$type<("guest" | "member")[]>(),
  },
  (t) => [check("database_props_hidden_from_check", sql`${t.hiddenFrom} <@ array['guest','member']::text[]`), index("database_props_order").on(t.databasePageId, t.position)],
);

/** Workspace option library (docs/migrations/7.2-workspace-options.sql): options created in any Select, Multi-select ('select') or Status column, offered to every table in the workspace. */
export const workspaceOptions = pgTable(
  "workspace_options",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<"select" | "status">(),
    name: text("name").notNull(),
    color: text("color").notNull(),
    grp: text("grp").$type<"todo" | "in_progress" | "complete">(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("workspace_options_name").on(t.workspaceId, t.kind, sql`lower(${t.name})`)],
);

/* 1D: saved views (workspace-plan §3.4, §3.7) */
/**
 * A table's saved views. host_page_id null: a tab on the table's own page; set: a linked view placed on
 * another page (host_block_id). owner_id set: a personal view, visible only to that person (TB-4).
 * spec: ViewSpec (src/lib/views/spec.ts), validated on write, read leniently.
 */
export const databaseViews = pgTable(
  "database_views",
  {
    id: id(),
    databasePageId: uuid("database_page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    hostPageId: uuid("host_page_id").references(() => pages.id, { onDelete: "cascade" }),
    hostBlockId: text("host_block_id"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    spec: jsonb("spec").$type<Record<string, unknown>>().notNull().default({}),
    position: sortKey("position"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("database_views_order").on(t.databasePageId, t.position), index("database_views_host").on(t.hostPageId)],
);
/* end 1D */

/** Tables saved as templates, usable in any teamspace of the workspace. */
export const dbTemplates = pgTable("db_templates", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  name: text("name").notNull(),
  description: text("description"),
  definition: jsonb("definition").$type<Definition>().notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

/** 7.2 table history (docs/migrations/7.2-table-versions.sql): a table's columns, views, rows and links at a moment (src/server/table-versions.ts). */
export const tableVersions = pgTable(
  "table_versions",
  {
    id: id(),
    databasePageId: uuid("database_page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    label: text("label"),
    auto: boolean("auto").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("table_versions_db").on(t.databasePageId, t.createdAt)],
);

/* 7.1 page history and templates --------------------------------------- */

/**
 * WS-10 page history: snapshots of a page body's Yjs state, written by server/collab.ts (at most one per
 * 5 minutes per page, plus one when everyone leaves) and before each restore. editor_ids: who changed it since the last one.
 */
export const pageVersions = pgTable(
  "page_versions",
  {
    id: id(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    state: bytea("state").notNull(),
    editorIds: uuid("editor_ids").array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: createdAt(),
  },
  (t) => [index("page_versions_page").on(t.pageId, t.createdAt)],
);

/** WS-9 page templates, workspace-wide. content[0] is the page itself, then its subpages (src/lib/page-templates.ts). */
export const pageTemplates = pgTable("page_templates", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  name: text("name").notNull(),
  /** One line shown on /templates. */
  description: text("description"),
  content: jsonb("content").$type<TemplatePage[]>().notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/* 7.1 WS-7 notifications (Inbox) ------------------------------------- */

/**
 * "X mentioned you on <page>". Written by the collab server when a stored page body or comment holds a
 * new person mention (src/lib/mentions.ts). The primary key (user_id, source_id) is the de-dupe:
 * source_id is the mention chip's own id, so the same mention never notifies twice.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").notNull().defaultRandom().unique(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    /** Null for a notice with no page (a teamspace request to a teamspace with no pages); its link is detail.href. */
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "cascade" }),
    /** sent_to_you: someone sent this page, block, row or comment (Send dialog); show: "Show to…", which also toasts. */
    kind: text("kind").notNull().$type<"mention" | "comment_mention" | "sent_to_you" | "show" | "reminder" | "meeting" | "access_request" | "access_granted" | "drive_access_request" | "drive_access_granted" | "drive_move_failed" | "google_reconnect" | "teamspace_request" | "client_invited" | "comment" | "assignment" | "review" | "update" | "system" | "form" | "reminder_view" | "alert" | "connector_attention">(),
    sourceId: text("source_id").notNull(),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Archived (done) in the Inbox: out of All and Unread, kept under Archived. Archiving also marks it read. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** For sent_to_you and show: what was sent (src/lib/send.ts NotificationDetail). */
    detail: jsonb("detail").$type<{ subject?: string; message?: string; blockId?: string; label?: string; invite?: boolean; suggestion?: string; requestId?: string }>(),
    /* 7.7 (SN-5 to SN-14): all null or defaulted, so an insert the old way is unchanged. Null category = derive from kind; null delivery_state = not evaluated yet. */
    updatedAt: updatedAt(),
    category: text("category").$type<"mention" | "assignment" | "review" | "comment" | "reminder" | "meeting" | "update" | "system">(),
    actorLabel: text("actor_label"),
    params: jsonb("params").notNull().default(sql`'{}'::jsonb`).$type<Record<string, unknown>>(),
    groupKey: text("group_key"),
    groupCount: integer("group_count").notNull().default(1),
    isDirected: boolean("is_directed").notNull().default(false),
    reviewState: text("review_state").$type<"open" | "approved" | "changes_requested" | "cancelled">(),
    deliveryState: text("delivery_state").$type<"evaluated" | "skipped">(),
    pushState: text("push_state").$type<"none" | "pending" | "sent" | "skipped" | "failed">(),
    pushAfter: timestamp("push_after", { withTimezone: true }),
    emailState: text("email_state").$type<"none" | "pending" | "sent" | "skipped" | "failed">(),
    emailDueAt: timestamp("email_due_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.sourceId] }),
    index("notifications_inbox").on(t.userId, t.createdAt),
    index("notifications_unread_user").on(t.userId).where(sql`${t.readAt} is null and ${t.archivedAt} is null`),
    index("notifications_group_open").on(t.groupKey, t.userId).where(sql`${t.readAt} is null`),
    index("notifications_push_due").on(t.pushAfter).where(sql`${t.pushState} = 'pending'`),
    index("notifications_email_due").on(t.emailDueAt).where(sql`${t.emailState} = 'pending'`),
    index("notifications_unevaluated").on(t.createdAt).where(sql`${t.deliveryState} is null`),
  ],
);

/* 7.1 WS-18 proofing ---------------------------------------------------- */

/** A file under review (an image, PDF or video). Each upload of it is a version; pins belong to one version. */
export const proofAssets = pgTable("proof_assets", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  /** The page the file sits on; access follows it (src/server/proof.ts). Null for files with no page. */
  pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

/** Version n of an asset. A file is in at most one asset, so /proof/<fileId> finds its asset. */
export const proofVersions = pgTable(
  "proof_versions",
  {
    id: id(),
    assetId: uuid("asset_id").notNull().references(() => proofAssets.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    fileId: uuid("file_id").notNull().unique().references(() => files.id),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("proof_versions_asset").on(t.assetId, t.number)],
);

/**
 * A numbered pin on a version. x and y are hundredths of a percent of the media box (0–10000), so pins
 * stay put at any zoom. time_ms: video position. page: PDF page (pins sit on the page as the browser fits it).
 */
export const proofPins = pgTable(
  "proof_pins",
  {
    id: id(),
    versionId: uuid("version_id").notNull().references(() => proofVersions.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    x: integer("x").notNull(),
    y: integer("y").notNull(),
    timeMs: integer("time_ms"),
    page: integer("page"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("proof_pins_version").on(t.versionId, t.number), check("proof_pins_xy", sql`${t.x} between 0 and 10000 and ${t.y} between 0 and 10000`)],
);

/** The thread on a pin, oldest first. */
export const proofComments = pgTable(
  "proof_comments",
  {
    id: id(),
    pinId: uuid("pin_id").notNull().references(() => proofPins.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("proof_comments_pin").on(t.pinId, t.createdAt)],
);

/* 7.6 Sharing (AC-3, AC-4, AC-12, AC-17) -------------------------------- */

/** Page levels, lowest first (src/lib/access.ts). */

/** A page shared with one person or with every member of a teamspace. Subpages inherit it (src/lib/access.ts). */
export const pageShares = pgTable(
  "page_shares",
  {
    id: id(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "cascade" }),
    /** 7.3: a meeting shared with an organisation team (group); its members get the share while they are in it. */
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "cascade" }),
    level: pageLevel("level").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    /** 7.1: the share stops applying at this moment (Viewer and Commenter only). */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** 7.1 "Anyone in the workspace": no person or teamspace. */
    workspaceWide: boolean("workspace_wide").notNull().default(false),
    /** 7.6 AC-7: what a client may do on this page besides view. */
    clientActions: text("client_actions").array().notNull().default(sql`'{}'::text[]`).$type<("comment" | "approve" | "forms")[]>(),
    /** 7.6 AC-4: shares made together (include subpages) share a batch. */
    batchId: uuid("batch_id"),
  },
  (t) => [
    check("page_shares_client_actions_check", sql`${t.clientActions} <@ array['comment','approve','forms']::text[]`),
    index("page_shares_batch").on(t.batchId).where(sql`${t.batchId} is not null`),
    check("page_shares_one_principal", sql`(${t.userId} is not null)::int + (${t.teamspaceId} is not null)::int + (${t.teamId} is not null)::int + ${t.workspaceWide}::int = 1`),
    uniqueIndex("page_shares_workspace").on(t.pageId).where(sql`${t.workspaceWide}`),
    uniqueIndex("page_shares_user").on(t.pageId, t.userId),
    uniqueIndex("page_shares_teamspace").on(t.pageId, t.teamspaceId),
    uniqueIndex("page_shares_team").on(t.pageId, t.teamId),
    index("page_shares_team_id").on(t.teamId),
    index("page_shares_user_id").on(t.userId),
  ],
);

/**
 * "Anyone with the link" (/s/<token>): view or comment, no sign-in. A page has at most one live link
 * (revoked_at null and not expired); revoking stamps revoked_at and takes effect on the next request.
 */
export const shareLinks = pgTable(
  "share_links",
  {
    id: id(),
    /** 144 random bits, base64url. */
    token: text("token").notNull().unique(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    level: pageLevel("level").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** 7.6 AC-12 */
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
  },
  (t) => [index("share_links_page").on(t.pageId), check("share_links_level", sql`${t.level} in ('view', 'comment', 'edit')`)],
);

/** 7.1 Request access: pending until an owner or sharer approves (creates the share) or denies. */
export const pageAccessRequests = pgTable(
  "page_access_requests",
  {
    id: id(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    message: text("message").notNull().default(""),
    status: text("status").notNull().default("pending").$type<"pending" | "approved" | "denied">(),
    level: pageLevel("level"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("page_access_requests_pending").on(t.pageId, t.userId).where(sql`${t.status} = 'pending'`), check("page_access_requests_status_check", sql`${t.status} in ('pending', 'approved', 'denied')`)],
);

/** 7.1: who opened a link with its token. Only they get the link's level inside the app (src/server/pages.ts linkLevelFor). */
export const shareLinkRedemptions = pgTable(
  "share_link_redemptions",
  {
    linkId: uuid("link_id").notNull().references(() => shareLinks.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.userId] })],
);

/**
 * AC-17 audit log, minimal: sharing, public links and link visitors' comments for now.
 * action e.g. "share.add", "share.remove", "link.create", "link.revoke", "visitor.comment"; detail is free-form.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    /** 7.6 AC-17: labels kept so the line still reads after a person or page is gone. The table is append-only (trigger audit_log_append_only). */
    actorLabel: text("actor_label"),
    targetType: text("target_type"),
    targetId: uuid("target_id"),
    targetLabel: text("target_label"),
  },
  (t) => [index("audit_log_page").on(t.pageId, t.createdAt), index("audit_log_workspace").on(t.workspaceId, t.createdAt)],
);

/*
 * Email sent by PBS (Send dialog, test emails): one row per recipient, for auditing and Settings ▸ Sent mail.
 * status: sent (SMTP accepted it), logged ("Log only" delivery, nothing left the server), failed (error says why).
 * item_ref says what was sent: page:<id>, block:<pageId>#<blockId>, row:<id>, comment:<pageId>/<threadId> or test.
 */
export const outbox = pgTable(
  "outbox",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    senderId: uuid("sender_id").references(() => users.id, { onDelete: "set null" }),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    html: text("html").notNull(),
    text: text("text").notNull(),
    status: text("status").notNull().$type<"sent" | "logged" | "failed">(),
    error: text("error"),
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
    itemRef: text("item_ref"),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [index("outbox_sender").on(t.senderId, t.createdAt), index("outbox_workspace").on(t.workspaceId, t.createdAt)],
);

/*
 * "My components" (docs/components-catalogue.md): blocks a person saved from a page, inserted again from the
 * + Component gallery and listed on /templates. blocks: BlockNote blocks without ids (src/lib/components.ts stripIds).
 */
export const savedComponents = pgTable(
  "saved_components",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    description: text("description"),
    blocks: jsonb("blocks").$type<Record<string, unknown>[]>().notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("saved_components_workspace").on(t.workspaceId, t.createdAt)],
);

/* 5B: page analytics (workspace-plan §3.7) */
/** Superseded by page_stats (7.4); no longer written. The old page_events table (docs/migrations/7.4-page-events.sql) is also no longer written or declared here; drop it with the commented statement in 7.4-page-stats.sql. */
export const pageViews = pgTable(
  "page_views",
  {
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    count: integer("count").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId, t.day] }), index("page_views_page_day").on(t.pageId, t.day)],
);
/**
 * 7.4 page analytics as counters (src/lib/page-events.ts has the upserts, docs/migrations/7.4-page-stats.sql the tables).
 * One row per page, and one per page and person: bounded by pages and people x pages, never appended.
 */
export const pageStats = pgTable("page_stats", {
  pageId: uuid("page_id").primaryKey().references(() => pages.id, { onDelete: "cascade" }),
  viewCount: integer("view_count").notNull().default(0),
  editCount: integer("edit_count").notNull().default(0),
  lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
  lastViewedBy: uuid("last_viewed_by").references(() => users.id, { onDelete: "set null" }),
  lastEditedAt: timestamp("last_edited_at", { withTimezone: true }),
  lastEditedBy: uuid("last_edited_by").references(() => users.id, { onDelete: "set null" }),
});
export const pagePersonStats = pgTable(
  "page_person_stats",
  {
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    views: integer("views").notNull().default(0),
    edits: integer("edits").notNull().default(0),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    lastEditedAt: timestamp("last_edited_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId] })],
);
/* end 5B */

/**
 * 7.2 Status history: one row per change of a Status cell (written by the pages trigger in docs/migrations/7.2-status-transitions.sql).
 * from_option is null for a status set for the first time; the time before the first row is spent in its from_option.
 */
export const statusTransitions = pgTable(
  "status_transitions",
  {
    id: id(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    propId: uuid("prop_id").notNull(),
    fromOption: text("from_option"),
    toOption: text("to_option"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    by: uuid("by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("status_transitions_page").on(t.pageId, t.at)],
);

/* 4C: reminders (workspace-plan §3.7) */
/**
 * One reminder for one person, fired once into the Inbox (and email if set up) by server/reminders.ts.
 * source_id: an "@remind" chip's id (synced from the page body), or "prop:<database_props.id>" for a date
 * property reminder on row page_id, which fires offset_minutes before the cell's date (src/lib/reminders.ts).
 * sent_at set: already fired (or set too far in the past to fire); moving the time clears it.
 */
export const reminders = pgTable(
  "reminders",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    remindAt: timestamp("remind_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    offsetMinutes: integer("offset_minutes"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("reminders_source").on(t.userId, t.pageId, t.sourceId), index("reminders_due").on(t.remindAt).where(sql`${t.sentAt} is null`)],
);
/* end 4C */

/* 3D: row templates (workspace-plan §3.7, TB-9) */
/**
 * A table's row templates: `defaults` maps property ids to values, or to {token:"me"} / {token:"today"}
 * (src/lib/row-templates.ts). content_page_id: a page whose body a new row copies. is_default: used by the
 * plain "New" button, for view_id's tab only, or (view_id null) for every tab without its own default.
 */
export const rowTemplates = pgTable(
  "row_templates",
  {
    id: id(),
    databasePageId: uuid("database_page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    defaults: jsonb("defaults").$type<Record<string, unknown>>().notNull().default({}),
    contentPageId: uuid("content_page_id").references(() => pages.id, { onDelete: "set null" }),
    isDefault: boolean("is_default").notNull().default(false),
    viewId: uuid("view_id").references(() => databaseViews.id, { onDelete: "set null" }),
    position: sortKey("position"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("row_templates_order").on(t.databasePageId, t.position)],
);
/* end 3D */

/* 3C: relations (workspace-plan §3.6) */
/**
 * One link of a relation property: from_row_id links to to_row_id (a row of the table the relation points at).
 * A two-way relation writes a second row for the paired property, in the same transaction. Relation values are
 * never kept in pages.props; reads join this table (src/server/relations.ts).
 */
export const rowLinks = pgTable(
  "row_links",
  {
    id: id(),
    propId: uuid("prop_id").notNull().references(() => databaseProps.id, { onDelete: "cascade" }),
    fromRowId: uuid("from_row_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    toRowId: uuid("to_row_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    position: sortKey("position"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("row_links_unique").on(t.propId, t.fromRowId, t.toRowId), index("row_links_to").on(t.propId, t.toRowId)],
);
/* end 3C */

/* 7.2.5: a relation field can also link teamspaces and people (docs/migrations/7.2.5-object-links.sql); pages of every kind use row_links. */
export const objectLinks = pgTable(
  "object_links",
  {
    id: id(),
    propId: uuid("prop_id").notNull().references(() => databaseProps.id, { onDelete: "cascade" }),
    fromRowId: uuid("from_row_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    position: sortKey("position"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("object_links_teamspace").on(t.propId, t.fromRowId, t.teamspaceId).where(sql`${t.teamspaceId} is not null`),
    uniqueIndex("object_links_user").on(t.propId, t.fromRowId, t.userId).where(sql`${t.userId} is not null`),
    index("object_links_from").on(t.propId, t.fromRowId),
  ],
);

/* 7.2.11: forms (TB-11) */
export const databaseForms = pgTable(
  "database_forms",
  {
    id: id(),
    databasePageId: uuid("database_page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    title: text("title").notNull(),
    description: text("description"),
    fields: jsonb("fields").$type<Record<string, unknown>[]>().notNull().default([]),
    thankYou: text("thank_you").notNull().default("Thanks, your response has been recorded."),
    /** Legacy mirror of status = 'open'; status is what is read. */
    enabled: boolean("enabled").notNull().default(true),
    notifyOwners: boolean("notify_owners").notNull().default(true),
    /** PRD forms: name in the list, who may open it, draft/open/closed, button text, redirect (https), limits, row template, people told. */
    name: text("name").notNull(),
    access: text("access").notNull().default("public").$type<"members" | "public" | "chosen">(),
    status: text("status").notNull().default("open").$type<"draft" | "open" | "closed">(),
    submitLabel: text("submit_label").notNull().default("Submit"),
    redirectUrl: text("redirect_url"),
    acceptUntil: timestamp("accept_until", { withTimezone: true }),
    maxSubmissions: integer("max_submissions"),
    submissionsCount: integer("submissions_count").notNull().default(0),
    rowTemplateId: uuid("row_template_id").references(() => rowTemplates.id, { onDelete: "set null" }),
    notifyUserIds: uuid("notify_user_ids").array().notNull().default(sql`'{}'::uuid[]`),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Scheduled opening (migration 7.2-forms-schedule): next time it opens by itself, how it repeats, and the chosen people. */
    opensAt: timestamp("opens_at", { withTimezone: true }),
    opensRepeat: text("opens_repeat").$type<"daily" | "weekly" | "monthly">(),
    chosenUserIds: uuid("chosen_user_ids").array().notNull().default(sql`'{}'::uuid[]`),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("database_forms_db").on(t.databasePageId, t.createdAt)],
);
/* end 7.2.11 */

/** One row per answer: counts and abuse limits. ip_hash = sha256(ip + daily salt); the address is never stored. */
export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: id(),
    formId: uuid("form_id").notNull().references(() => databaseForms.id, { onDelete: "cascade" }),
    rowId: uuid("row_id").references(() => pages.id, { onDelete: "set null" }),
    submittedBy: uuid("submitted_by").references(() => users.id),
    ipHash: text("ip_hash"),
    outcome: text("outcome").notNull().$type<"accepted" | "spam_blocked">(),
    createdAt: createdAt(),
  },
  (t) => [index("form_submissions_form").on(t.formId, t.createdAt.desc()), index("form_submissions_ip").on(t.ipHash, t.createdAt)],
);

/* forms-fix: public form rate limits (H3) */
/**
 * Submission counts per bucket per one-minute window: "ip:<sha256>:<formId>" or "form:<formId>". Upserted by
 * POST /api/forms/[token]/submit; rows older than a few minutes are deleted on the way.
 */
export const formRateLimits = pgTable(
  "form_rate_limits",
  {
    bucket: text("bucket").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    hits: integer("hits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.windowStart] }), index("form_rate_limits_window").on(t.windowStart)],
);
/* end forms-fix */

/* 7.2.18: recurring rows (TB-19) */
/**
 * A row's repeat schedule (one per row): `schedule` is src/lib/recurrence.ts scheduleSchema (rule, start, end or
 * count, due-date column, template, lead days). The scheduler (server/recurrence.ts) makes copies as owner_id;
 * next_date is the next occurrence still to make (null: the series is over); paused_reason is set when the owner
 * can no longer edit the table.
 */
export const recurrences = pgTable(
  "recurrences",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    databasePageId: uuid("database_page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    rowId: uuid("row_id").notNull().unique().references(() => pages.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull().references(() => users.id),
    schedule: jsonb("schedule").$type<Record<string, unknown>>().notNull(),
    nextDate: date("next_date", { mode: "string" }),
    lastMade: date("last_made", { mode: "string" }),
    pausedReason: text("paused_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("recurrences_next").on(t.nextDate).where(sql`${t.pausedReason} is null`)],
);
/** Each occurrence made (row_id) or skipped, once: the primary key is the scheduler's idempotency key. */
export const recurrenceRuns = pgTable(
  "recurrence_runs",
  {
    recurrenceId: uuid("recurrence_id").notNull().references(() => recurrences.id, { onDelete: "cascade" }),
    occurrence: date("occurrence", { mode: "string" }).notNull(),
    rowId: uuid("row_id").references(() => pages.id, { onDelete: "set null" }),
    skipped: boolean("skipped").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.recurrenceId, t.occurrence] })],
);
/* end 7.2.18 */

/* 7.0/7.6: sign-in (src/server/auth.ts). Both tables keep only a SHA-256 of the token, never the token. */
/** A signed-in browser: id is sha256(pbs_session cookie). Who is signed in is an email; its workspaces are its users rows. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    /** Raw User-Agent at sign-in (Settings ▸ Sessions and devices parses it) and the client IP, masked (192.168.x.x). */
    userAgent: text("user_agent"),
    ip: text("ip"),
    /** 7.6 AC-8: made by the emergency link: 2 hours, a red bar on every screen. */
    emergency: boolean("emergency").notNull().default(false),
  },
  (t) => [index("sessions_email").on(t.email)],
);
/** One-time email sign-in links: id is sha256(token); deleted when used, dead after expires_at. */
export const loginTokens = pgTable("login_tokens", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  emergency: boolean("emergency").notNull().default(false),
});
/* end 7.0/7.6 */

/* 7.0 Organisation settings: teams (departments) per organisation, separate from teamspaces. */
export const teams = pgTable(
  "teams",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    description: text("description"),
    leadUserId: uuid("lead_user_id").references(() => users.id, { onDelete: "set null" }),
    /** A colour from TEAM_COLORS (src/lib/org.ts). */
    color: text("color").notNull().default("gray"),
    emoji: text("emoji"),
    createdAt: createdAt(),
    /** 7.6 AC-4: a clients team holds only clients; fixed after creation. */
    kind: text("kind").notNull().default("members").$type<"members" | "clients">(),
  },
  (t) => [index("teams_workspace").on(t.workspaceId), check("teams_kind_check", sql`${t.kind} in ('members','clients')`)],
);
export const teamMembers = pgTable(
  "team_members",
  {
    teamId: uuid("team_id").notNull().references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index("team_members_user").on(t.userId)],
);

/* 7.3 Meetings (docs/spec/7.3.md, docs/meetings.md) ------------------------------------------------------------- */
/*
 * A meeting is a page of kind "meeting" in its owner's My pages (meetings.id = pages.id), so sharing (page_shares),
 * Trash, favourites and links come from the page model. Attendees with an account get a Can edit share.
 * Firm-wide meeting rules live in workspaces.settings "meetings" (src/lib/meetings/settings.ts).
 * Fixed value lists are text with a CHECK (not pg enums), like pages.kind.
 */
const inList = (col: unknown, values: readonly string[]) => sql`${col} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;
export const MEETING_LANGUAGES = ["en", "hi", "hinglish"] as const;
export const MEETING_MODES = ["in_person", "online", "upload", "phone_call", "notes_only"] as const;
export const MEETING_STATUSES = ["scheduled", "recording", "paused", "processing", "ready", "failed", "cancelled", "not_recorded"] as const;
export const MEETING_CONTEXT_TYPES = ["teamspace", "page", "client", "calendar_event", "personal"] as const;
export const MEETING_PLATFORMS = ["none", "google_meet", "zoom", "teams", "jitsi", "other", "webex"] as const;
export const PLATFORM_STATUSES = ["none", "pending", "ready", "needs_connection", "failed"] as const;
export type MeetingContextType = (typeof MEETING_CONTEXT_TYPES)[number];
export type ContextAccess = "follow" | "invitees_only";
export const JOB_STATUSES = ["none", "queued", "running", "ready", "failed"] as const;
export type MeetingLanguage = (typeof MEETING_LANGUAGES)[number];
export type MeetingMode = (typeof MEETING_MODES)[number];
export type MeetingStatus = (typeof MEETING_STATUSES)[number];
export type JobStatus = (typeof JOB_STATUSES)[number];
export type TemplateSection = { id: string; title: string; hint?: string; kind: "text" | "list" | "decisions" | "action_items" };
export type TemplateSnapshot = { name?: string; sections?: TemplateSection[]; summaryInstructions?: string | null; iconEmoji?: string | null };
export type SummaryPoint = { id: string; text: string; segment_ids: string[]; manual?: boolean };
export type NoteTopic = { id: string; title: string; points: SummaryPoint[] };
export type NoteListItem = { id: string; text: string; segment_ids: string[]; by?: string | null; when?: string | null; manual?: boolean; /** The bold start of `text`. */ lead?: string; /** Its details, one level down. */ sub?: string[] };
export type NoteSection = { id: string; title: string; items: NoteListItem[] };

export const meetingTemplates = pgTable(
  "meeting_templates",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    description: text("description"),
    iconEmoji: text("icon_emoji"),
    sections: jsonb("sections").$type<TemplateSection[]>().notNull(),
    summaryInstructions: text("summary_instructions"),
    titlePattern: text("title_pattern").notNull().default("{template}, {date}"),
    defaultMode: text("default_mode").$type<"in_person" | "online" | null>(),
    defaultLanguage: text("default_language").$type<MeetingLanguage | null>(),
    defaultAttendeeIds: uuid("default_attendee_ids").array().notNull().default(sql`'{}'::uuid[]`),
    defaultTaskTargetId: uuid("default_task_target_id").references((): AnyPgColumn => meetingTaskTargets.id, { onDelete: "set null" }),
    noteKind: text("note_kind").notNull().default("general"),
    position: sortKey("position"),
    useCount: integer("use_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    updatedBy: uuid("updated_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("meeting_templates_name").on(t.workspaceId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index("meeting_templates_order").on(t.workspaceId, t.position).where(sql`${t.deletedAt} is null`),
    check("meeting_templates_name_len", sql`char_length(${t.name}) between 1 and 60`),
  ],
);

export const meetings = pgTable(
  "meetings",
  {
    /** Same as the meeting's page id. */
    id: uuid("id").primaryKey().references(() => pages.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    templateId: uuid("template_id").references(() => meetingTemplates.id, { onDelete: "set null" }),
    templateSnapshot: jsonb("template_snapshot").$type<TemplateSnapshot>().notNull().default({}),
    mode: text("mode").notNull().$type<MeetingMode>(),
    language: text("language").notNull().$type<MeetingLanguage>(),
    status: text("status").notNull().default("recording").$type<MeetingStatus>(),
    stoppedReason: text("stopped_reason").$type<"user" | "auto_stale" | "limit_reached" | "error" | null>(),
    ownerUserId: uuid("owner_user_id").notNull().references(() => users.id),
    linkedPageId: uuid("linked_page_id").references(() => pages.id, { onDelete: "set null" }),
    /** Where the meeting lives (7.3 build plan section 4): teamspace, page/row, client page, calendar event or personal. context_id is null only for personal. */
    contextType: text("context_type").notNull().default("personal").$type<MeetingContextType>(),
    contextId: uuid("context_id"),
    contextAccess: text("context_access").notNull().default("invitees_only").$type<ContextAccess>(),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "set null" }),
    heldAt: timestamp("held_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    scheduledEnd: timestamp("scheduled_end", { withTimezone: true }),
    timeZone: text("time_zone"),
    agenda: text("agenda"),
    location: text("location"),
    /** Schedule options (7.3 providers): waitingRoom, autoTranscribe, reminderMinutes, dialIn, seriesId, recurrence. See lib/meetings/options.ts. */
    options: jsonb("options").$type<Record<string, unknown>>().notNull().default({}),
    platform: text("platform").notNull().default("none").$type<(typeof MEETING_PLATFORMS)[number]>(),
    joinUrl: text("join_url"),
    platformMeetingId: text("platform_meeting_id"),
    platformStatus: text("platform_status").notNull().default("none").$type<(typeof PLATFORM_STATUSES)[number]>(),
    platformError: text("platform_error"),
    platformCreatedBy: uuid("platform_created_by").references(() => users.id),
    externalEventId: text("external_event_id"),
    externalCalendarId: text("external_calendar_id"),
    recordedMs: bigint("recorded_ms", { mode: "number" }).notNull().default(0),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    /** Null until recording starts (a scheduled meeting has no consent yet). */
    consentAckBy: uuid("consent_ack_by").references(() => users.id),
    consentAckAt: timestamp("consent_ack_at", { withTimezone: true }),
    consentVersion: integer("consent_version"),
    consentText: text("consent_text"),
    summaryStatus: text("summary_status").notNull().default("none").$type<JobStatus>(),
    summaryProgress: text("summary_progress"),
    transcriptEditedSinceSummary: boolean("transcript_edited_since_summary").notNull().default(false),
    actionItemsTotal: smallint("action_items_total").notNull().default(0),
    actionItemsSent: smallint("action_items_sent").notNull().default(0),
    /** MT-18 (Later): unused in v1. */
    calendarEventId: uuid("calendar_event_id"),
    /** MT-22: the other party's number for a phone call. */
    phoneNumber: text("phone_number"),
    failureReason: text("failure_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("meetings_list").on(t.workspaceId, t.heldAt, t.id),
    index("meetings_status").on(t.workspaceId, t.status),
    index("meetings_linked").on(t.linkedPageId, t.heldAt),
    index("meetings_teamspace").on(t.teamspaceId, t.heldAt.desc()).where(sql`${t.teamspaceId} is not null`),
    index("meetings_context").on(t.contextType, t.contextId),
    uniqueIndex("meetings_external_event").on(t.workspaceId, t.externalEventId).where(sql`${t.externalEventId} is not null`),
    check("meetings_context_type", inList(t.contextType, MEETING_CONTEXT_TYPES)),
    check("meetings_context_consistent", sql`(${t.contextType} = 'personal') = (${t.contextId} is null)`),
    check("meetings_context_access", inList(t.contextAccess, ["follow", "invitees_only"])),
    check("meetings_platform", inList(t.platform, MEETING_PLATFORMS)),
    check("meetings_platform_status", inList(t.platformStatus, PLATFORM_STATUSES)),
    check("meetings_join_url", sql`${t.joinUrl} is null or ${t.joinUrl} ~ '^https://'`),
    check("meetings_link_ready", sql`${t.platformStatus} <> 'ready' or ${t.joinUrl} is not null`),
    index("meetings_heartbeat").on(t.status, t.lastHeartbeatAt).where(sql`${t.status} in ('recording', 'paused')`),
    check("meetings_mode", inList(t.mode, MEETING_MODES)),
    check("meetings_language", inList(t.language, MEETING_LANGUAGES)),
    check("meetings_status_v", inList(t.status, MEETING_STATUSES)),
    check("meetings_summary_status", inList(t.summaryStatus, JOB_STATUSES)),
  ],
);

export const meetingAttendees = pgTable(
  "meeting_attendees",
  {
    id: id(),
    meetingId: uuid("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id),
    displayName: text("display_name").notNull(),
    email: text("email"),
    isExternal: boolean("is_external").notNull().default(false),
    speakerLabel: text("speaker_label"),
    role: text("role").notNull().default("attendee").$type<"host" | "attendee" | "optional" | "viewer">(),
    rsvp: text("rsvp").notNull().default("pending").$type<"pending" | "accepted" | "declined" | "tentative">(),
    invitedAt: timestamp("invited_at", { withTimezone: true }),
    invitedVia: text("invited_via"),
    /** A guest/client account (users.role = guest) matched by email. */
    guestUserId: uuid("guest_user_id").references(() => users.id),
    addedBy: uuid("added_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("meeting_attendees_email").on(sql`lower(${t.email})`).where(sql`${t.email} is not null`),
    check("meeting_attendees_role", inList(t.role, ["host", "attendee", "optional", "viewer"])),
    check("meeting_attendees_rsvp", inList(t.rsvp, ["pending", "accepted", "declined", "tentative"])),
    uniqueIndex("meeting_attendees_user").on(t.meetingId, t.userId).where(sql`${t.userId} is not null`),
    uniqueIndex("meeting_attendees_speaker").on(t.meetingId, t.speakerLabel).where(sql`${t.speakerLabel} is not null`),
    check("meeting_attendees_external", sql`not ${t.isExternal} or ${t.userId} is null`),
    check("meeting_attendees_name", sql`char_length(${t.displayName}) between 1 and 80`),
  ],
);

export const meetingNotes = pgTable(
  "meeting_notes",
  {
    id: id(),
    meetingId: uuid("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id),
    /** BlockNote blocks (each with an id). */
    content: jsonb("content").$type<Record<string, unknown>[]>().notNull().default([]),
    plainText: text("plain_text").notNull().default(""),
    version: integer("version").notNull().default(1),
    enhanceStatus: text("enhance_status").notNull().default("none").$type<JobStatus>(),
    /** The person's blocks unchanged plus AI blocks (src/lib/meetings/enhance.ts). */
    enhancedContent: jsonb("enhanced_content").$type<Record<string, unknown>[] | null>(),
    enhancedFromVersion: integer("enhanced_from_version"),
    enhancedAt: timestamp("enhanced_at", { withTimezone: true }),
    enhanceError: text("enhance_error"),
    viewMode: text("view_mode").notNull().default("enhanced").$type<"enhanced" | "original">(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("meeting_notes_user").on(t.meetingId, t.userId)],
);

export type RecordingChannel = "mic" | "tab" | "upload";
export type FinalFile = { storage_key: string; mime: string; size_bytes: number };
export const recordings = pgTable(
  "recordings",
  {
    id: id(),
    meetingId: uuid("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<"live_mic" | "live_tab_and_mic" | "upload">(),
    status: text("status").notNull().default("open").$type<"open" | "finalizing" | "ready" | "failed">(),
    channels: text("channels").array().notNull().$type<RecordingChannel[]>(),
    pauses: jsonb("pauses").$type<{ at_ms: number; wall_start: string; wall_end?: string }[]>().notNull().default([]),
    durationMs: bigint("duration_ms", { mode: "number" }),
    finalFiles: jsonb("final_files").$type<Partial<Record<RecordingChannel, FinalFile>>>().notNull().default({}),
    totalBytes: bigint("total_bytes", { mode: "number" }).notNull().default(0),
    sourceName: text("source_name"),
    declaredBytes: bigint("declared_bytes", { mode: "number" }),
    clientInfo: jsonb("client_info").$type<Record<string, unknown>>().notNull().default({}),
    deleteAfter: date("delete_after", { mode: "string" }),
    deleteStatus: text("delete_status").notNull().default("kept").$type<"kept" | "due" | "deleted">(),
    lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
    deletionConfirmedBy: uuid("deletion_confirmed_by").references(() => users.id),
    audioDeletedAt: timestamp("audio_deleted_at", { withTimezone: true }),
    deleteError: text("delete_error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("recordings_meeting").on(t.meetingId), index("recordings_delete").on(t.deleteStatus, t.deleteAfter)],
);

export const recordingChunks = pgTable(
  "recording_chunks",
  {
    id: id(),
    recordingId: uuid("recording_id").notNull().references(() => recordings.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().$type<RecordingChannel>(),
    seq: integer("seq").notNull(),
    startMs: bigint("start_ms", { mode: "number" }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("recording_chunks_seq").on(t.recordingId, t.channel, t.seq), check("recording_chunks_size", sql`${t.sizeBytes} <= 67108864`)],
);

export const recordingGaps = pgTable(
  "recording_gaps",
  {
    id: id(),
    recordingId: uuid("recording_id").notNull().references(() => recordings.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().$type<RecordingChannel>(),
    startMs: bigint("start_ms", { mode: "number" }).notNull(),
    endMs: bigint("end_ms", { mode: "number" }).notNull(),
    reason: text("reason").notNull().$type<"network" | "mic_lost" | "tab_ended" | "browser_closed" | "server_restart" | "unknown">(),
    status: text("status").notNull().default("open").$type<"open" | "repairing" | "repaired" | "unrecoverable">(),
    repairedAt: timestamp("repaired_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("recording_gaps_status").on(t.recordingId, t.status), check("recording_gaps_range", sql`${t.endMs} > ${t.startMs}`)],
);

export const transcripts = pgTable("transcripts", {
  id: id(),
  meetingId: uuid("meeting_id").notNull().unique().references(() => meetings.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  providerModel: text("provider_model"),
  language: text("language").notNull().$type<MeetingLanguage>(),
  status: text("status").notNull().default("live").$type<"live" | "finalizing" | "ready" | "failed">(),
  segmentCount: integer("segment_count").notNull().default(0),
  wordCount: integer("word_count").notNull().default(0),
  editedSegmentCount: integer("edited_segment_count").notNull().default(0),
  metrics: jsonb("metrics").$type<{ p50?: number; p95?: number; samples?: number[]; reconnects?: number; gaps?: number }>().notNull().default({}),
  error: text("error"),
  finalizedAt: timestamp("finalized_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const transcriptSegments = pgTable(
  "transcript_segments",
  {
    id: id(),
    transcriptId: uuid("transcript_id").notNull().references(() => transcripts.id, { onDelete: "cascade" }),
    recordingId: uuid("recording_id").notNull().references(() => recordings.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().$type<RecordingChannel>(),
    speakerLabel: text("speaker_label").notNull(),
    startMs: bigint("start_ms", { mode: "number" }).notNull(),
    endMs: bigint("end_ms", { mode: "number" }).notNull(),
    text: text("text").notNull(),
    originalText: text("original_text"),
    detectedLanguage: text("detected_language"),
    confidence: real("confidence"),
    source: text("source").notNull().default("live").$type<"live" | "repair" | "upload">(),
    isSuppressed: boolean("is_suppressed").notNull().default(false),
    editedBy: uuid("edited_by").references(() => users.id),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("transcript_segments_order").on(t.transcriptId, t.startMs, t.id),
    uniqueIndex("transcript_segments_once").on(t.recordingId, t.channel, t.startMs),
    index("transcript_segments_trgm").using("gin", sql`${t.text} gin_trgm_ops`),
    check("transcript_segments_range", sql`${t.endMs} >= ${t.startMs}`),
    check("transcript_segments_len", sql`char_length(${t.text}) <= 4000`),
  ],
);

export const meetingSummaries = pgTable(
  "meeting_summaries",
  {
    id: id(),
    meetingId: uuid("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    isCurrent: boolean("is_current").notNull().default(false),
    status: text("status").notNull().default("queued").$type<"queued" | "running" | "ready" | "failed">(),
    trigger: text("trigger").notNull().$type<"stop" | "upload" | "regenerate" | "retry" | "manual">(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    language: text("language").notNull(),
    overview: text("overview"),
    keyPoints: jsonb("key_points").$type<SummaryPoint[]>().notNull().default([]),
    decisions: jsonb("decisions").$type<SummaryPoint[]>().notNull().default([]),
    noteKind: text("note_kind"),
    title: text("title"),
    tldr: text("tldr"),
    topics: jsonb("topics").$type<NoteTopic[]>().notNull().default([]),
    openQuestions: jsonb("open_questions").$type<NoteListItem[]>().notNull().default([]),
    followUps: jsonb("follow_ups").$type<NoteListItem[]>().notNull().default([]),
    sections: jsonb("sections").$type<NoteSection[]>().notNull().default([]),
    inputHash: text("input_hash").notNull(),
    edited: boolean("edited").notNull().default(false),
    editedBy: uuid("edited_by").references(() => users.id),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cachedTokens: integer("cached_tokens"),
    attempt: smallint("attempt").notNull().default(0),
    error: text("error"),
    requestedBy: uuid("requested_by").references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("meeting_summaries_version").on(t.meetingId, t.versionNo), uniqueIndex("meeting_summaries_current").on(t.meetingId).where(sql`${t.isCurrent}`)],
);

export type TaskFieldMap = { title: string; owner?: string; due?: string; detail?: string; meeting_link?: string; fixed?: { field_id: string; value: unknown }[] };
export const meetingTaskTargets = pgTable(
  "meeting_task_targets",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    /** The table (pages.kind 'database') that receives rows. */
    tableId: uuid("table_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    /** database_props ids per value. */
    fieldMap: jsonb("field_map").$type<TaskFieldMap>().notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("meeting_task_targets_name").on(t.workspaceId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    uniqueIndex("meeting_task_targets_default").on(t.workspaceId).where(sql`${t.isDefault} and ${t.deletedAt} is null`),
  ],
);

export const meetingActionItems = pgTable(
  "meeting_action_items",
  {
    id: id(),
    meetingId: uuid("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
    summaryId: uuid("summary_id").references(() => meetingSummaries.id, { onDelete: "set null" }),
    source: text("source").notNull().$type<"ai" | "person">(),
    text: text("text").notNull(),
    detail: text("detail"),
    ownerUserId: uuid("owner_user_id").references(() => users.id),
    ownerName: text("owner_name"),
    dueDate: date("due_date", { mode: "string" }),
    dueText: text("due_text"),
    sourceSegmentIds: uuid("source_segment_ids").array().notNull().default(sql`'{}'::uuid[]`),
    status: text("status").notNull().default("proposed").$type<"proposed" | "sent" | "dismissed" | "suggested">(),
    projectHint: text("project_hint"),
    priority: text("priority").$type<"low" | "medium" | "high" | "urgent" | null>(),
    sourceStartMs: bigint("source_start_ms", { mode: "number" }),
    noteBlockId: text("note_block_id"),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "set null" }),
    suggestedTeamspaceId: uuid("suggested_teamspace_id").references(() => teamspaces.id, { onDelete: "set null" }),
    suggestionReason: text("suggestion_reason"),
    reviewStatus: text("review_status").notNull().default("unreviewed").$type<"unreviewed" | "confirmed" | "suggested" | "dismissed">(),
    suggestedTo: uuid("suggested_to").references(() => users.id),
    confirmedBy: uuid("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    taskTargetId: uuid("task_target_id").references(() => meetingTaskTargets.id, { onDelete: "set null" }),
    taskRowId: uuid("task_row_id").references(() => pages.id, { onDelete: "set null" }),
    sentBy: uuid("sent_by").references(() => users.id),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sendError: text("send_error"),
    /** Ticked on the notes page or in the Action items tab (one list); not the same as sent to tasks. */
    doneAt: timestamp("done_at", { withTimezone: true }),
    doneBy: uuid("done_by").references(() => users.id),
    position: sortKey("position"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("meeting_action_items_meeting").on(t.meetingId, t.status), check("meeting_action_items_text", sql`char_length(${t.text}) between 1 and 300`)],
);

/** Which database is a teamspace's task table (phase D); field_map is the same shape as a task target's, plus priority and status. */
export type TeamspaceFieldMap = TaskFieldMap & { priority?: string; status_default?: string };
export const teamspaceTaskTables = pgTable("teamspace_task_tables", {
  teamspaceId: uuid("teamspace_id").primaryKey().references(() => teamspaces.id, { onDelete: "cascade" }),
  tableId: uuid("table_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
  fieldMap: jsonb("field_map").$type<TeamspaceFieldMap>().notNull().default({ title: "" }),
  setBy: uuid("set_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Where a row came from, so "New from meetings today" can pin without touching saved sorts. */
export const pageOrigins = pgTable(
  "page_origins",
  {
    pageId: uuid("page_id").primaryKey().references(() => pages.id, { onDelete: "cascade" }),
    source: text("source").notNull().$type<"meeting" | "form" | "api" | "mcp">(),
    sourceId: uuid("source_id").notNull(),
    sourceItemId: uuid("source_item_id"),
    createdOn: date("created_on", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("page_origins_source").on(t.source, t.sourceId), uniqueIndex("page_origins_item").on(t.sourceItemId).where(sql`${t.sourceItemId} is not null`)],
);

/** Which parts of a meeting a page share shows (page_shares on the meeting's page). No row: the member defaults (src/lib/meetings/scope.ts). */
export const meetingShareScopes = pgTable("meeting_share_scopes", {
  id: id(),
  meetingId: uuid("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
  shareId: uuid("share_id").notNull().unique().references(() => pageShares.id, { onDelete: "cascade" }),
  includeActionItems: boolean("include_action_items").notNull().default(true),
  includeNotes: boolean("include_notes").notNull().default(false),
  includeTranscript: boolean("include_transcript").notNull().default(true),
  includeAudio: boolean("include_audio").notNull().default(false),
  includeAgenda: boolean("include_agenda").notNull().default(true),
  includeJoinLink: boolean("include_join_link").notNull().default(true),
  includeAttendees: boolean("include_attendees").notNull().default(true),
  isGuest: boolean("is_guest").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Background jobs for meetings (PBS has no job queue): run by server/meetings-worker.ts inside the collab process.
 * dedupe_key: at most one queued or running job per key (e.g. "summarize:<meetingId>").
 */
export const meetingJobs = pgTable(
  "meeting_jobs",
  {
    id: id(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    dedupeKey: text("dedupe_key"),
    status: text("status").notNull().default("queued").$type<"queued" | "running" | "done" | "failed">(),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("meeting_jobs_due").on(t.status, t.runAt), uniqueIndex("meeting_jobs_dedupe").on(t.dedupeKey).where(sql`${t.status} in ('queued', 'running')`)],
);

/** MT-21 voice profiles: one per person (users row = membership), the embedding encrypted with APP_SECRET (src/server/secret-box.ts). */
export const voiceProfiles = pgTable("voice_profiles", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  /** Encrypted embedding (JSON number[]); null while the sample waits for the embedding service. */
  embedding: text("embedding"),
  modelVersion: text("model_version"),
  /** The enrolment sample on disk, deleted once the embedding is made. */
  sampleKey: text("sample_key"),
  status: text("status").notNull().default("pending").$type<"pending" | "ready" | "failed">(),
  error: text("error"),
  consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
  consentText: text("consent_text").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
/* end 7.3 */

/** 7.3 phase B: workspace keys and app credentials, one row per provider. Secret fields are sealed (src/server/secret-box.ts); only non-secret fields and last-4 hints are readable. */
export const INTEGRATION_PROVIDERS = ["anthropic", "google", "zoom", "microsoft", "email", "storage", "jitsi", "webex", "other"] as const;
export const integrationCredentials = pgTable(
  "integration_credentials",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().$type<(typeof INTEGRATION_PROVIDERS)[number]>(),
    publicConfig: jsonb("public_config").$type<Record<string, unknown>>().notNull().default({}),
    secretSealed: text("secret_sealed"),
    secretHint: text("secret_hint"),
    status: text("status").notNull().default("empty").$type<"empty" | "saved" | "ok" | "failed">(),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastTestOk: boolean("last_test_ok"),
    lastTestError: text("last_test_error"),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("integration_credentials_ws_provider").on(t.workspaceId, t.provider), check("integration_credentials_provider", inList(t.provider, INTEGRATION_PROVIDERS)), check("integration_credentials_status", inList(t.status, ["empty", "saved", "ok", "failed"]))],
);

/** Per-person OAuth grant (Google: Calendar events). Tokens sealed. */
export const userConnections = pgTable(
  "user_connections",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().$type<"google" | "zoom" | "microsoft" | "webex">(),
    accountEmail: text("account_email"),
    scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
    accessSealed: text("access_sealed"),
    refreshSealed: text("refresh_sealed"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    status: text("status").notNull().default("connected").$type<"connected" | "expired" | "revoked" | "error">(),
    lastError: text("last_error"),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAt(),
    /* 7.5 (docs/migrations/7.5-google-connection.sql) */
    googleSub: text("google_sub"),
    /** Last 8 Drive folders this person chose, newest first. */
    recentFolders: jsonb("recent_folders").$type<{ id: string; driveId: string | null; name: string; path: string }[]>().notNull().default([]),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    reconnectNotifiedAt: timestamp("reconnect_notified_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("user_connections_user_provider").on(t.userId, t.provider), uniqueIndex("user_connections_google_sub").on(t.workspaceId, t.googleSub).where(sql`google_sub is not null`), index("user_connections_ws").on(t.workspaceId, t.provider), check("user_connections_provider", inList(t.provider, ["google", "zoom", "microsoft", "webex"])), check("user_connections_status", inList(t.status, ["connected", "expired", "revoked", "error"]))],
);

/* 7.4 Calendar (docs/migrations/7.4-calendar.sql). Text + CHECK like 7.3; the migration holds every constraint, the ones below are the ones worth reading next to the columns. */
const CAL_COLOURS = ["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple", "orange"] as const;
export type CalendarColour = (typeof CAL_COLOURS)[number];
export type CalendarAttendee = { email: string; name?: string; response?: string; optional?: boolean; organizer?: boolean; self?: boolean; resource?: boolean };

/** One Google calendar a person can see, with its sync position. connection_id is user_connections.id. */
export const googleCalendars = pgTable(
  "google_calendars",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id").notNull().references(() => userConnections.id, { onDelete: "cascade" }),
    googleId: text("google_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    timeZone: text("time_zone").notNull().default("Asia/Kolkata"),
    googleColour: text("google_colour").notNull().default("#4285F4"),
    colourOverride: text("colour_override").$type<CalendarColour>(),
    accessRole: text("access_role").notNull().$type<"owner" | "writer" | "reader" | "free_busy_reader">(),
    isPrimary: boolean("is_primary").notNull().default(false),
    isShown: boolean("is_shown").notNull().default(false),
    isPushCalendar: boolean("is_push_calendar").notNull().default(false),
    syncToken: text("sync_token"),
    windowStart: timestamp("window_start", { withTimezone: true }),
    windowEnd: timestamp("window_end", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    syncState: text("sync_state").notNull().default("never").$type<"never" | "ok" | "error">(),
    syncError: text("sync_error"),
    watchChannelId: uuid("watch_channel_id").unique(),
    watchResourceId: text("watch_resource_id"),
    watchExpiresAt: timestamp("watch_expires_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("google_calendars_user_google").on(t.userId, t.googleId),
    index("google_calendars_shown_synced").on(t.isShown, t.lastSyncedAt).where(sql`${t.deletedAt} is null`),
    index("google_calendars_watch_expires").on(t.watchExpiresAt),
    check("google_calendars_role", inList(t.accessRole, ["owner", "writer", "reader", "free_busy_reader"])),
    check("google_calendars_colour", sql`${t.colourOverride} is null or ${inList(t.colourOverride, CAL_COLOURS)}`),
    check("google_calendars_sync_state", inList(t.syncState, ["never", "ok", "error"])),
    check("google_calendars_push_hidden", sql`not ${t.isPushCalendar} or not ${t.isShown}`),
  ],
);

/** The cached copy of Google events; a repeating event is one row per occurrence. All-day events are drawn by start_date/end_date (end exclusive). */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    calendarId: uuid("calendar_id").notNull().references(() => googleCalendars.id, { onDelete: "cascade" }),
    googleEventId: text("google_event_id").notNull(),
    icalUid: text("ical_uid"),
    recurringEventId: text("recurring_event_id"),
    title: text("title").notNull().default(""),
    description: text("description"),
    location: text("location"),
    isAllDay: boolean("is_all_day").notNull().default(false),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    startDate: date("start_date"),
    endDate: date("end_date"),
    timeZone: text("time_zone").notNull(),
    status: text("status").notNull().default("confirmed").$type<"confirmed" | "tentative">(),
    myResponse: text("my_response").notNull().default("none").$type<"none" | "needs_action" | "accepted" | "declined" | "tentative">(),
    attendees: jsonb("attendees").$type<CalendarAttendee[]>().notNull().default([]),
    organizerEmail: text("organizer_email"),
    creatorEmail: text("creator_email"),
    conferenceUrl: text("conference_url"),
    htmlLink: text("html_link").notNull(),
    visibility: text("visibility").notNull().default("default"),
    colorId: text("color_id"),
    canEdit: boolean("can_edit").notNull().default(false),
    createdInApp: boolean("created_in_app").notNull().default(false),
    etag: text("etag").notNull(),
    googleUpdatedAt: timestamp("google_updated_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("calendar_events_calendar_google").on(t.calendarId, t.googleEventId),
    index("calendar_events_ical_uid").on(t.icalUid),
    index("calendar_events_series").on(t.calendarId, t.recurringEventId),
    index("calendar_events_range").on(t.calendarId, t.startsAt, t.endsAt).where(sql`${t.deletedAt} is null`),
    check("calendar_events_range_ok", sql`${t.endsAt} >= ${t.startsAt}`),
    check("calendar_events_all_day", sql`not ${t.isAllDay} or (${t.startDate} is not null and ${t.endDate} is not null)`),
    check("calendar_events_status", inList(t.status, ["confirmed", "tentative"])),
    check("calendar_events_response", inList(t.myResponse, ["none", "needs_action", "accepted", "declined", "tentative"])),
  ],
);

/** The firm's shared Google calendars that table dates are pushed to (Admin only). owner_connection_id is user_connections.id. */
export const calendarPushCalendars = pgTable(
  "calendar_push_calendars",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    googleId: text("google_id").notNull(),
    ownerConnectionId: uuid("owner_connection_id").references(() => userConnections.id, { onDelete: "set null" }),
    timeZone: text("time_zone").notNull().default("Asia/Kolkata"),
    shareMode: text("share_mode").notNull().default("domain").$type<"domain" | "people">(),
    sharedWithEmails: text("shared_with_emails").array().notNull().default(sql`'{}'::text[]`),
    status: text("status").notNull().default("active").$type<"active" | "owner_lost" | "error" | "missing_in_google">(),
    statusReason: text("status_reason"),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("calendar_push_calendars_ws_google").on(t.workspaceId, t.googleId),
    check("calendar_push_calendars_share", inList(t.shareMode, ["domain", "people"])),
    check("calendar_push_calendars_status", inList(t.status, ["active", "owner_lost", "error", "missing_in_google"])),
  ],
);

/** A table (or saved view) switched on for the calendar and/or pushed. No foreign keys on table_id, view_id and the field ids: a deleted field leaves a broken source to fix. */
export const calendarSources = pgTable(
  "calendar_sources",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    kind: text("kind").notNull().default("table").$type<"table" | "view">(),
    /** The database page id. */
    tableId: uuid("table_id").notNull(),
    /** database_views.id */
    viewId: uuid("view_id"),
    /** database_props.id */
    dateFieldId: uuid("date_field_id").notNull(),
    endDateFieldId: uuid("end_date_field_id"),
    name: text("name").notNull(),
    colour: text("colour").notNull().default("blue").$type<CalendarColour>(),
    showOnCalendar: boolean("show_on_calendar").notNull().default(true),
    pushEnabled: boolean("push_enabled").notNull().default(false),
    pushCalendarId: uuid("push_calendar_id").references(() => calendarPushCalendars.id, { onDelete: "set null" }),
    pushTitleMode: text("push_title_mode").notNull().default("table_and_row").$type<"row_title" | "table_and_row" | "busy_only">(),
    pushStatus: text("push_status").notNull().default("off").$type<"off" | "backfilling" | "active" | "paused" | "error">(),
    pushStatusReason: text("push_status_reason"),
    pushLastRunAt: timestamp("push_last_run_at", { withTimezone: true }),
    status: text("status").notNull().default("ok").$type<"ok" | "broken">(),
    statusReason: text("status_reason"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    updatedBy: uuid("updated_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("calendar_sources_table").on(t.tableId),
    uniqueIndex("calendar_sources_unique").on(t.tableId, t.dateFieldId, sql`coalesce(${t.viewId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`${t.deletedAt} is null`),
    check("calendar_sources_kind", inList(t.kind, ["table", "view"])),
    check("calendar_sources_view", sql`(${t.kind} = 'view') = (${t.viewId} is not null)`),
    check("calendar_sources_colour", inList(t.colour, CAL_COLOURS)),
    check("calendar_sources_push", sql`not ${t.pushEnabled} or ${t.pushCalendarId} is not null`),
    check("calendar_sources_title_mode", inList(t.pushTitleMode, ["row_title", "table_and_row", "busy_only"])),
    check("calendar_sources_push_status", inList(t.pushStatus, ["off", "backfilling", "active", "paused", "error"])),
    check("calendar_sources_status", inList(t.status, ["ok", "broken"])),
  ],
);

/** One pushed table row and its Google event. row_id has no foreign key, on purpose (the item outlives the row until its event is deleted). */
export const calendarPushItems = pgTable(
  "calendar_push_items",
  {
    id: id(),
    sourceId: uuid("source_id").notNull().references(() => calendarSources.id, { onDelete: "cascade" }),
    rowId: uuid("row_id").notNull(),
    pushCalendarId: uuid("push_calendar_id").notNull().references(() => calendarPushCalendars.id),
    googleEventId: text("google_event_id").notNull(),
    status: text("status").notNull().default("pending").$type<"pending" | "synced" | "error" | "removed">(),
    payloadHash: text("payload_hash"),
    attempts: smallint("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastPushedAt: timestamp("last_pushed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("calendar_push_items_source_row").on(t.sourceId, t.rowId),
    index("calendar_push_items_status").on(t.status, t.nextAttemptAt),
    check("calendar_push_items_status_ok", inList(t.status, ["pending", "synced", "error", "removed"])),
  ],
);

/** One row per person: calendar page settings. */
export const calendarPrefs = pgTable(
  "calendar_prefs",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
    defaultView: text("default_view").notNull().default("week").$type<"day" | "week" | "month" | "agenda">(),
    weekStartsOn: smallint("week_starts_on").notNull().default(1),
    showWeekends: boolean("show_weekends").notNull().default(true),
    showDeclined: boolean("show_declined").notNull().default(false),
    hiddenSourceIds: uuid("hidden_source_ids").array().notNull().default(sql`'{}'::uuid[]`),
    secondaryTimezone: text("secondary_timezone"),
    defaultEventCalendarId: uuid("default_event_calendar_id").references(() => googleCalendars.id, { onDelete: "set null" }),
    defaultAddMeet: boolean("default_add_meet").notNull().default(true),
    defaultDurationMin: smallint("default_duration_min").notNull().default(30),
    taskSourceId: uuid("task_source_id").references(() => calendarSources.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("calendar_prefs_view", inList(t.defaultView, ["day", "week", "month", "agenda"])), check("calendar_prefs_week", sql`${t.weekStartsOn} in (0, 1)`), check("calendar_prefs_duration", sql`${t.defaultDurationMin} in (15, 30, 45, 60, 90, 120)`)],
);

/** The hours a person is available, one row per weekday (0 Sunday to 6 Saturday), in their own time zone. */
export const calendarWorkingHours = pgTable(
  "calendar_working_hours",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    weekday: smallint("weekday").notNull(),
    isWorking: boolean("is_working").notNull().default(true),
    startTime: time("start_time").notNull().default("10:00"),
    endTime: time("end_time").notNull().default("18:30"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("calendar_working_hours_user_day").on(t.userId, t.weekday), check("calendar_working_hours_weekday", sql`${t.weekday} between 0 and 6`), check("calendar_working_hours_range", sql`${t.endTime} > ${t.startTime}`)],
);

/* 7.5 Google Workspace: Drive (docs/migrations/7.5-drive.sql). Text + CHECK; the migration holds every constraint. */
export type DrivePreviewKind = "doc" | "sheet" | "slides" | "form" | "image" | "pdf" | "video" | "audio" | "office" | "folder" | "other";

/** One Google Drive file or folder the workspace knows about. Blocks and table cells point at this row; only name, type and ids are kept, never content. */
export const driveFileLinks = pgTable(
  "drive_file_links",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    driveFileId: text("drive_file_id").notNull(),
    driveId: text("drive_id"),
    kind: text("kind").notNull().$type<"file" | "folder">(),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    previewKind: text("preview_kind").notNull().$type<DrivePreviewKind>(),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    driveModifiedAt: timestamp("drive_modified_at", { withTimezone: true }),
    webViewLink: text("web_view_link").notNull(),
    metaRefreshedAt: timestamp("meta_refreshed_at", { withTimezone: true }).notNull().defaultNow(),
    firstLinkedBy: uuid("first_linked_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("drive_file_links_ws_file").on(t.workspaceId, t.driveFileId)],
);

/** Whether one person could open one file a moment ago, so a page with many Drive files loads fast. Never trusted past expires_at. */
export const driveAccessCache = pgTable(
  "drive_access_cache",
  {
    id: id(),
    connectionId: uuid("connection_id").notNull().references(() => userConnections.id, { onDelete: "cascade" }),
    driveFileId: text("drive_file_id").notNull(),
    state: text("state").notNull().$type<"open" | "no_access" | "trashed">(),
    canEdit: boolean("can_edit").notNull().default(false),
    canComment: boolean("can_comment").notNull().default(false),
    canAddChildren: boolean("can_add_children").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("drive_access_cache_conn_file").on(t.connectionId, t.driveFileId), index("drive_access_cache_expires").on(t.expiresAt)],
);

/** "Request access" presses: one per person per file per day. */
export const driveAccessRequests = pgTable(
  "drive_access_requests",
  {
    id: id(),
    linkId: uuid("link_id").notNull().references(() => driveFileLinks.id, { onDelete: "cascade" }),
    requesterUserId: uuid("requester_user_id").notNull().references(() => users.id),
    notifiedUserId: uuid("notified_user_id").references(() => users.id),
    /** The page the card was on: where the Inbox notices hang. */
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
    message: text("message"),
    status: text("status").notNull().default("sent").$type<"sent" | "no_recipient" | "resolved">(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("drive_access_requests_link").on(t.linkId, t.requesterUserId, t.createdAt.desc())],
);

/** Which pages hold a Drive link: a link id resolves only for a viewer who can open one of them (docs/migrations/7.5-drive-link-pages.sql). */
export const driveLinkPages = pgTable(
  "drive_link_pages",
  {
    linkId: uuid("link_id").notNull().references(() => driveFileLinks.id, { onDelete: "cascade" }),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.pageId] }), index("drive_link_pages_page").on(t.pageId)],
);

/** A teamspace's (or a page's) Drive folder (GW-5). One live row per teamspace and per page. */
export const driveFolderMappings = pgTable(
  "drive_folder_mappings",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    scopeType: text("scope_type").notNull().$type<"teamspace" | "page">(),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "cascade" }),
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "cascade" }),
    driveFolderId: text("drive_folder_id").notNull(),
    driveId: text("drive_id"),
    folderName: text("folder_name").notNull(),
    folderPath: text("folder_path").notNull(),
    setBy: uuid("set_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check("drive_folder_mappings_scope", sql`(${t.scopeType} = 'teamspace' and ${t.teamspaceId} is not null and ${t.pageId} is null) or (${t.scopeType} = 'page' and ${t.pageId} is not null and ${t.teamspaceId} is null)`),
    uniqueIndex("drive_folder_mappings_teamspace").on(t.teamspaceId).where(sql`${t.deletedAt} is null and ${t.teamspaceId} is not null`),
    uniqueIndex("drive_folder_mappings_page").on(t.pageId).where(sql`${t.deletedAt} is null and ${t.pageId} is not null`),
  ],
);

/** Every Google Doc, Sheet or Slides file the app created (GW-3). */
export const googleCreatedFiles = pgTable(
  "google_created_files",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    linkId: uuid("link_id").notNull().unique().references(() => driveFileLinks.id),
    kind: text("kind").notNull().$type<"doc" | "sheet" | "slides">(),
    name: text("name").notNull(),
    parentFolderId: text("parent_folder_id").notNull(),
    parentFolderName: text("parent_folder_name").notNull(),
    inSharedDrive: boolean("in_shared_drive").notNull().default(false),
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("google_created_files_creator").on(t.createdBy, t.createdAt.desc())],
);

/** One row per "Move to Drive" / "Copy to app" job (GW-13). */
export const fileMoves = pgTable(
  "file_moves",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    fileId: uuid("file_id").notNull().references(() => files.id, { onDelete: "cascade" }),
    direction: text("direction").notNull().$type<"to_drive" | "to_app">(),
    status: text("status").notNull().default("queued").$type<"queued" | "running" | "done" | "failed" | "cancelled">(),
    targetFolderId: text("target_folder_id"),
    targetFolderName: text("target_folder_name"),
    sourceStorageKey: text("source_storage_key"),
    sourceDriveFileId: text("source_drive_file_id"),
    newDriveFileId: text("new_drive_file_id"),
    md5Checksum: text("md5_checksum"),
    bytesTotal: bigint("bytes_total", { mode: "number" }).notNull(),
    bytesDone: bigint("bytes_done", { mode: "number" }).notNull().default(0),
    attempt: smallint("attempt").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    requestedBy: uuid("requested_by").notNull().references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("file_moves_active_file").on(t.fileId).where(sql`${t.status} in ('queued','running')`)],
);

/* 7.6 Access and clients (docs/migrations/7.6-access.sql, docs/spec/7.6-build-plan.md section 3) ------------------ */
/** AC-23: a client's firm. row_id links a row of the firm's Clients table (no foreign key). */
export const clientCompanies = pgTable(
  "client_companies",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    rowId: uuid("row_id"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("client_companies_ws_name").on(t.workspaceId, sql`lower(${t.name})`), check("client_companies_name_check", sql`char_length(${t.name}) between 1 and 80`)],
);

/** AC-20: capability sets for members; they only add rights. */
export const ORG_CAPABILITIES = ["invite", "create_teamspaces", "view_audit", "export", "manage_teams", "manage_teamspace_settings"] as const;
export const orgRoles = pgTable(
  "org_roles",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    capabilities: text("capabilities").array().notNull().default(sql`'{}'::text[]`).$type<(typeof ORG_CAPABILITIES)[number][]>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("org_roles_ws_name").on(t.workspaceId, sql`lower(${t.name})`),
    check("org_roles_name_check", sql`char_length(${t.name}) between 1 and 80`),
    check("org_roles_capabilities_check", sql`${t.capabilities} <@ array['invite','create_teamspaces','view_audit','export','manage_teams','manage_teamspace_settings']::text[]`),
  ],
);

/** AC-10: a table view shared with one person or one group. */
export const viewShares = pgTable(
  "view_shares",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
    viewId: uuid("view_id").notNull().references(() => databaseViews.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    check("view_shares_one_principal", sql`(${t.userId} is not null)::int + (${t.teamId} is not null)::int = 1`),
    uniqueIndex("view_shares_user").on(t.viewId, t.userId),
    uniqueIndex("view_shares_team").on(t.viewId, t.teamId),
    index("view_shares_ws").on(t.workspaceId),
    index("view_shares_user_id").on(t.userId).where(sql`${t.userId} is not null`),
  ],
);

/** AC-10, AC-23, AC-7: what a client sees of a shared view. extra_filter is validated in code (7.2 filter schema). */
export const clientViewScopes = pgTable(
  "client_view_scopes",
  {
    id: id(),
    viewShareId: uuid("view_share_id").notNull().unique().references(() => viewShares.id, { onDelete: "cascade" }),
    extraFilter: jsonb("extra_filter").$type<Record<string, unknown>>().notNull().default({ op: "and", children: [] }),
    fieldIds: uuid("field_ids").array().notNull(),
    companyMode: boolean("company_mode").notNull().default(false),
    allowRowPeek: boolean("allow_row_peek").notNull().default(false),
    allowExport: boolean("allow_export").notNull().default(false),
    allowApproveProp: uuid("allow_approve_prop"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("client_view_scopes_fields_check", sql`cardinality(${t.fieldIds}) >= 1`)],
);

/** AC-2: a request to join a closed teamspace. */
export const teamspaceJoinRequests = pgTable(
  "teamspace_join_requests",
  {
    id: id(),
    teamspaceId: uuid("teamspace_id").notNull().references(() => teamspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    message: text("message").notNull().default(""),
    status: text("status").notNull().default("pending").$type<"pending" | "granted" | "dismissed">(),
    handledBy: uuid("handled_by").references(() => users.id, { onDelete: "set null" }),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("teamspace_join_requests_pending").on(t.teamspaceId, t.userId).where(sql`${t.status} = 'pending'`),
    check("teamspace_join_requests_status_check", sql`${t.status} in ('pending','granted','dismissed')`),
    check("teamspace_join_requests_message_check", sql`char_length(${t.message}) <= 500`),
  ],
);
/* end 7.6 */

/* 7.7 Search, notifications and API (docs/migrations/7.7-platform.sql). The migration holds the CHECK constraints. */
const wsRef = () => uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" });

/** SN-1/2/4: a derived, rebuildable copy for search. Hidden-property text is kept apart (owners and admins only). */
export const searchDocuments = pgTable(
  "search_documents",
  {
    id: id(),
    workspaceId: wsRef(),
    entityType: text("entity_type").notNull().$type<"page" | "row" | "file">(),
    entityId: uuid("entity_id").notNull(),
    pageId: uuid("page_id"),
    teamspaceId: uuid("teamspace_id"),
    tableId: uuid("table_id"),
    title: text("title").notNull().default(""),
    titleNorm: text("title_norm").notNull().default(""),
    bodyText: text("body_text").notNull().default(""),
    bodyHiddenText: text("body_hidden_text").notNull().default(""),
    sections: jsonb("sections").notNull().default(sql`'[]'::jsonb`).$type<unknown[]>(),
    tsv: tsvector("tsv"),
    tsvHidden: tsvector("tsv_hidden"),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    sourceVersion: text("source_version"),
    sourceEditorId: uuid("source_editor_id"),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("search_documents_entity").on(t.entityType, t.entityId),
    index("search_documents_ws_teamspace").on(t.workspaceId, t.teamspaceId),
    index("search_documents_tsv").using("gin", t.tsv),
    index("search_documents_tsv_hidden").using("gin", t.tsvHidden),
    index("search_documents_title_trgm").using("gin", sql`${t.titleNorm} gin_trgm_ops`),
  ],
);

export const searchIndexState = pgTable("search_index_state", {
  id: id(),
  workspaceId: wsRef().unique(),
  status: text("status").notNull().default("idle").$type<"idle" | "running" | "failed">(),
  total: integer("total").notNull().default(0),
  done: integer("done").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  error: text("error"),
});

/** SN-6/7/13: one row per person; created on first read with the PRD defaults. */
export const notificationPreferences = pgTable("notification_preferences", {
  id: id(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  categories: jsonb("categories").notNull().default(sql`'{}'::jsonb`).$type<Record<string, { push?: boolean; email?: boolean }>>(),
  emailDelayMinutes: integer("email_delay_minutes").notNull().default(30),
  digestEnabled: boolean("digest_enabled").notNull().default(false),
  digestHour: smallint("digest_hour").notNull().default(8),
  digestWeekdaysOnly: boolean("digest_weekdays_only").notNull().default(false),
  pushHideTitles: boolean("push_hide_titles").notNull().default(false),
  lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
  digestUnsubEpoch: integer("digest_unsub_epoch").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    workspaceId: wsRef(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    /** Sealed with secret-box; never the plain auth secret. */
    authSealed: text("auth_sealed").notNull(),
    deviceLabel: text("device_label"),
    userAgent: text("user_agent"),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    failureCount: integer("failure_count").notNull().default(0),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("push_subscriptions_user").on(t.userId).where(sql`${t.revokedAt} is null`)],
);

/** SN-8. */
export const follows = pgTable(
  "follows",
  {
    id: id(),
    workspaceId: wsRef(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    mode: text("mode").notNull().default("following").$type<"following" | "not_following" | "muted">(),
    reason: text("reason").notNull().default("manual").$type<"manual" | "creator" | "commenter" | "assigned">(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("follows_user_page").on(t.userId, t.pageId), index("follows_page").on(t.pageId).where(sql`${t.mode} = 'following'`)],
);

/** SN-8/14: last seen people per person property of a row; baselined silently on first sight. */
export const rowPersonState = pgTable(
  "row_person_state",
  {
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    propId: uuid("prop_id").notNull(),
    userIds: uuid("user_ids").array().notNull().default(sql`'{}'::uuid[]`),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.propId] })],
);

/** SN-7/10/12: organisation switches (the PRD's integration_settings). */
export const platformSettings = pgTable("platform_settings", {
  id: id(),
  workspaceId: wsRef().unique(),
  apiEnabled: boolean("api_enabled").notNull().default(true),
  mcpEnabled: boolean("mcp_enabled").notNull().default(false),
  mcpAllowWrite: boolean("mcp_allow_write").notNull().default(true),
  defaultTokenExpiryDays: integer("default_token_expiry_days").notNull().default(90),
  defaultEmailDelayMinutes: integer("default_email_delay_minutes").notNull().default(30),
  emailEnabled: boolean("email_enabled").notNull().default(true),
  maxUploadMb: integer("max_upload_mb").notNull().default(25),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** SN-11: no column holds a secret; token_hash is SHA-256 of the whole secret. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    workspaceId: wsRef(),
    name: text("name").notNull(),
    description: text("description"),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    mode: text("mode").notNull().default("read").$type<"read" | "write">(),
    status: text("status").notNull().default("active").$type<"active" | "paused" | "revoked">(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ownerId: uuid("owner_id").notNull().references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    rateLimitPerMin: integer("rate_limit_per_min").notNull().default(120),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastUsedIp: text("last_used_ip"),
    useCount: bigint("use_count", { mode: "number" }).notNull().default(0),
    pauseReason: text("pause_reason"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("api_tokens_ws_name_live").on(t.workspaceId, sql`lower(${t.name})`).where(sql`${t.status} <> 'revoked'`),
    index("api_tokens_owner").on(t.ownerId),
  ],
);

/** A token with no scope row reaches nothing. Exactly one of table_id and teamspace_id is set. */
export const apiTokenScopes = pgTable(
  "api_token_scopes",
  {
    id: id(),
    tokenId: uuid("token_id").notNull().references(() => apiTokens.id, { onDelete: "cascade" }),
    scopeType: text("scope_type").notNull().$type<"table" | "teamspace">(),
    tableId: uuid("table_id").references(() => pages.id, { onDelete: "cascade" }),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("api_token_scopes_table").on(t.tokenId, t.tableId).where(sql`${t.tableId} is not null`),
    uniqueIndex("api_token_scopes_teamspace").on(t.tokenId, t.teamspaceId).where(sql`${t.teamspaceId} is not null`),
  ],
);

/** SN-12: public clients only (no client secret exists). */
export const mcpOauthClients = pgTable("mcp_oauth_clients", {
  id: id(),
  clientId: text("client_id").notNull().unique(),
  clientName: text("client_name").notNull().default(""),
  redirectUris: text("redirect_uris").array().notNull().default(sql`'{}'::text[]`),
  scope: text("scope").notNull().default("read"),
  registeredIp: text("registered_ip"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** SN-12: every secret column is a SHA-256 hash; scopes always contains "read". */
export const mcpGrants = pgTable(
  "mcp_grants",
  {
    id: id(),
    workspaceId: wsRef(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull().references(() => mcpOauthClients.clientId),
    scopes: text("scopes").array().notNull().default(sql`'{read}'::text[]`).$type<("read" | "write")[]>(),
    resource: text("resource"),
    status: text("status").notNull().default("pending").$type<"pending" | "active" | "revoked">(),
    codeHash: text("code_hash"),
    codeChallenge: text("code_challenge"),
    redirectUri: text("redirect_uri"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    accessHash: text("access_hash"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    refreshHash: text("refresh_hash"),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    prevRefreshHash: text("prev_refresh_hash"),
    label: text("label"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    useCount: bigint("use_count", { mode: "number" }).notNull().default(0),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
    revokeReason: text("revoke_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("mcp_grants_code_hash").on(t.codeHash).where(sql`${t.codeHash} is not null`),
    uniqueIndex("mcp_grants_access_hash").on(t.accessHash).where(sql`${t.accessHash} is not null`),
    uniqueIndex("mcp_grants_refresh_hash").on(t.refreshHash).where(sql`${t.refreshHash} is not null`),
    uniqueIndex("mcp_grants_prev_refresh_hash").on(t.prevRefreshHash).where(sql`${t.prevRefreshHash} is not null`),
    index("mcp_grants_user").on(t.userId),
  ],
);

/** SN-12: the pending authorisation a consent page confirms; single use, bound to the signed-in person. */
export const oauthConsents = pgTable(
  "oauth_consents",
  {
    id: id(),
    workspaceId: wsRef(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull().references(() => mcpOauthClients.clientId),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    state: text("state"),
    resource: text("resource"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull().default(sql`now() + interval '10 minutes'`),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("oauth_consents_expires").on(t.expiresAt)],
);

/** SN-10/11/12: no bodies, no arguments, no cell values, no headers. A 90-day purge loop trims it. */
export const apiCallLog = pgTable(
  "api_call_log",
  {
    id: id(),
    workspaceId: wsRef(),
    source: text("source").notNull().$type<"api" | "mcp">(),
    tokenId: uuid("token_id").references(() => apiTokens.id, { onDelete: "set null" }),
    grantId: uuid("grant_id").references(() => mcpGrants.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    operation: text("operation"),
    method: text("method"),
    path: text("path"),
    statusCode: integer("status_code"),
    errorCode: text("error_code"),
    isWrite: boolean("is_write").notNull().default(false),
    targetType: text("target_type"),
    targetIds: uuid("target_ids").array().notNull().default(sql`'{}'::uuid[]`),
    requestBytes: integer("request_bytes"),
    responseBytes: integer("response_bytes"),
    durationMs: integer("duration_ms"),
    ip: text("ip"),
    idempotencyKey: text("idempotency_key"),
    resultRef: jsonb("result_ref").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("api_call_log_idem").on(t.tokenId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    index("api_call_log_ws_created").on(t.workspaceId, t.createdAt),
  ],
);

/** SN-10: replay answer kept 24 hours; fingerprint is SHA-256 of method, path and body. */
export const apiIdempotency = pgTable(
  "api_idempotency",
  {
    tokenId: uuid("token_id").notNull().references(() => apiTokens.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull().default("running").$type<"running" | "done">(),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tokenId, t.key] })],
);
/* end 7.7 */

/* 7.8 General platform. Same names as docs/migrations/7.8-general.sql: drizzle-kit push drops undeclared CHECKs ------- */

/** GP-3: the first-run wizard, one row per installation. A database that already had a workspace holds "complete". */
export const setupState = pgTable(
  "setup_state",
  {
    id: id(),
    singleton: boolean("singleton").notNull().default(true),
    status: text("status").notNull().default("not_started").$type<"not_started" | "in_progress" | "workspace_created" | "complete">(),
    currentStep: text("current_step").notNull().default("firm"),
    draft: jsonb("draft").notNull().default({}).$type<Record<string, unknown>>(),
    setupTokenHash: text("setup_token_hash"),
    tokenFailures: smallint("token_failures").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    firstAdminId: uuid("first_admin_id").references(() => users.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("setup_state_singleton").on(t.singleton),
    uniqueIndex("setup_state_workspace").on(t.workspaceId),
    check("setup_state_singleton_check", sql`${t.singleton} = true`),
    check("setup_state_status_check", sql`${t.status} in ('not_started','in_progress','workspace_created','complete')`),
  ],
);

/** GP-6/7: email is stored lower case; only the link token's SHA-256 is kept. */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    workspaceId: wsRef(),
    email: text("email").notNull(),
    name: text("name"),
    role: workspaceRole("role").notNull().default("member"),
    status: text("status").notNull().default("pending").$type<"pending" | "accepted" | "revoked" | "expired">(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    tokenHash: text("token_hash").notNull(),
    message: text("message"),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    sendCount: smallint("send_count").notNull().default(0),
    emailStatus: text("email_status").notNull().default("not_sent").$type<"not_sent" | "sent" | "failed" | "disabled">(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("invitations_token_hash").on(t.tokenHash),
    uniqueIndex("invitations_pending_email").on(t.workspaceId, t.email).where(sql`${t.status} = 'pending'`),
    index("invitations_ws_status").on(t.workspaceId, t.status, t.createdAt.desc()),
    check("invitations_email_check", sql`${t.email} = lower(${t.email})`),
    check("invitations_name_check", sql`char_length(${t.name}) <= 80`),
    check("invitations_status_check", sql`${t.status} in ('pending','accepted','revoked','expired')`),
    check("invitations_message_check", sql`char_length(${t.message}) <= 500`),
    check("invitations_send_count_check", sql`${t.sendCount} between 0 and 5`),
    check("invitations_email_status_check", sql`${t.emailStatus} in ('not_sent','sent','failed','disabled')`),
  ],
);

export const invitationTeamspaces = pgTable(
  "invitation_teamspaces",
  {
    id: id(),
    invitationId: uuid("invitation_id").notNull().references(() => invitations.id, { onDelete: "cascade" }),
    teamspaceId: uuid("teamspace_id").notNull().references(() => teamspaces.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member").$type<"owner" | "member">(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invitation_teamspaces_pair").on(t.invitationId, t.teamspaceId),
    check("invitation_teamspaces_role_check", sql`${t.role} in ('owner','member')`),
  ],
);

/** GP-8: no row means the welcome flow is done (everyone who existed before 7.8). */
export const onboardingState = pgTable(
  "onboarding_state",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    welcomeStatus: text("welcome_status").notNull().default("pending").$type<"pending" | "in_progress" | "completed" | "skipped">(),
    currentStep: text("current_step").notNull().default("profile"),
    completedSteps: text("completed_steps").array().notNull().default(sql`'{}'::text[]`),
    dismissedTips: text("dismissed_tips").array().notNull().default(sql`'{}'::text[]`),
    firstSignedInAt: timestamp("first_signed_in_at", { withTimezone: true }),
    welcomeFinishedAt: timestamp("welcome_finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("onboarding_state_user").on(t.userId),
    check("onboarding_state_welcome_status_check", sql`${t.welcomeStatus} in ('pending','in_progress','completed','skipped')`),
    check("onboarding_state_dismissed_tips_check", sql`cardinality(${t.dismissedTips}) <= 100`),
  ],
);

/** GP-4: full workspace exports. fileName is a random name (no path); only the token's SHA-256 is kept. */
export const workspaceExports = pgTable(
  "workspace_exports",
  {
    id: id(),
    workspaceId: wsRef(),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("queued").$type<"queued" | "running" | "ready" | "downloaded" | "expired" | "failed">(),
    fileName: text("file_name"),
    bytes: bigint("bytes", { mode: "number" }),
    tokenHash: text("token_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    downloadedAt: timestamp("downloaded_at", { withTimezone: true }),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("workspace_exports_token_hash").on(t.tokenHash),
    uniqueIndex("workspace_exports_one_active").on(t.workspaceId).where(sql`${t.status} in ('queued', 'running')`),
    check("workspace_exports_status_check", sql`${t.status} in ('queued','running','ready','downloaded','expired','failed')`),
    check("workspace_exports_file_name_check", sql`${t.fileName} !~ '[/\\\\]'`),
  ],
);

/** GP-2/3: "worker" is the collab process, written every minute. */
export const serviceHeartbeats = pgTable("service_heartbeats", {
  name: text("name").primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

/** GP-2: migration files already run; filled by scripts/migrate.ts only. Declared so drizzle-kit push keeps it. */
export const schemaMigrations = pgTable("schema_migrations", {
  name: text("name").primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
});
/* end 7.8 */

/* 7.9 Alerts, automations and connectors. Same names as docs/migrations/7.9-automations.sql (which also holds the pages_outbox trigger, grants and policies) */

const emptyObject = sql`'{}'::jsonb`;
const emptyUuids = sql`'{}'::uuid[]`;
const emptyTexts = sql`'{}'::text[]`;
const stamp = (name: string) => timestamp(name, { withTimezone: true });

/** Row events waiting for the collab process (src/server/automations/events.ts). No foreign keys: a purged row still has its event. */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    /** No foreign key, here and in row_change_log: a key to the organisation deadlocked edits with the Trash purge. */
    workspaceId: uuid("workspace_id").notNull(),
    tableId: uuid("table_id").notNull(),
    rowId: uuid("row_id").notNull(),
    kind: text("kind").notNull().$type<"row.created" | "row.updated" | "row.deleted" | "comment.created">(),
    /** {title, props, computed, meta}: RowSnapshot. */
    before: jsonb("before").$type<{ title: string; props: Record<string, unknown>; computed: Record<string, unknown>; meta: { createdAt: string; createdBy: string; editedAt: string | null; editedBy: string | null; number: number | null } }>(),
    after: jsonb("after").$type<{ title: string; props: Record<string, unknown>; computed: Record<string, unknown>; meta: { createdAt: string; createdBy: string; editedAt: string | null; editedBy: string | null; number: number | null } }>(),
    actorId: uuid("actor_id"),
    source: jsonb("source").$type<{ kind: "connector" | "webhook" | "workflow"; id: string; label: string }>(),
    commentId: text("comment_id"),
    /** A row.created that is a restore from the Trash. */
    restored: boolean("restored").notNull().default(false),
    /** Set when the row's events are first taken together; a retry takes the same batch. */
    batchId: uuid("batch_id"),
    at: stamp("at").notNull().defaultNow(),
    attempts: smallint("attempts").notNull().default(0),
    nextAt: stamp("next_at"),
    doneAt: stamp("done_at"),
    error: text("error"),
  },
  (t) => [
    index("outbox_events_due").on(t.at).where(sql`${t.doneAt} is null`),
    index("outbox_events_done").on(t.doneAt).where(sql`${t.doneAt} is not null`),
    index("outbox_events_pending").on(t.rowId, t.id).where(sql`${t.doneAt} is null`),
    uniqueIndex("outbox_events_comment").on(t.rowId, t.commentId).where(sql`${t.commentId} is not null`),
    check("outbox_events_kind_check", sql`${t.kind} in ('row.created','row.updated','row.deleted','comment.created')`),
  ],
);

/** Who besides a person changed a row: the history shows the label. Written by the pages_outbox trigger. */
export const rowChangeLog = pgTable(
  "row_change_log",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<"connector" | "webhook" | "workflow">(),
    sourceId: uuid("source_id").notNull(),
    label: text("label").notNull(),
    /** Changed property ids, and "title". */
    propIds: text("prop_ids").array().notNull().default(emptyTexts),
    created: boolean("created").notNull().default(false),
    at: stamp("at").notNull().defaultNow(),
  },
  (t) => [
    index("row_change_log_page").on(t.pageId, t.at.desc()),
    index("row_change_log_ws").on(t.workspaceId),
    check("row_change_log_kind_check", sql`${t.kind} in ('connector','webhook','workflow')`),
  ],
);

export const alertRules = pgTable(
  "alert_rules",
  {
    id: id(),
    workspaceId: wsRef(),
    tableId: uuid("table_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    scope: text("scope").notNull().$type<"table" | "personal">(),
    triggerKind: text("trigger_kind").notNull().$type<"enters_view" | "date_reached" | "field_changed_to" | "number_crosses">(),
    triggerConfig: jsonb("trigger_config").notNull().$type<Record<string, unknown>>(),
    filter: jsonb("filter").$type<Record<string, unknown>>(),
    recipients: jsonb("recipients").notNull().$type<{ personProps: string[]; roles: ("owner" | "admin" | "member")[]; userIds: string[]; rowClient: boolean }>(),
    channels: text("channels").array().notNull().$type<("inbox" | "push" | "email" | "slack")[]>(),
    slackTarget: jsonb("slack_target").$type<{ kind: "dm" } | { kind: "channel"; channelId: string }>(),
    messageTemplate: text("message_template"),
    templateKey: text("template_key"),
    status: text("status").notNull().default("active").$type<"active" | "paused" | "broken">(),
    brokenReason: text("broken_reason"),
    createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "cascade" }),
    lastFiredAt: stamp("last_fired_at"),
    /** Date rules: the end of the last window checked. */
    checkedAt: stamp("checked_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("alert_rules_ws_id").on(t.workspaceId, t.id),
    index("alert_rules_ws_table").on(t.workspaceId, t.tableId),
    index("alert_rules_watch").on(t.tableId).where(sql`${t.status} = 'active' and ${t.triggerKind} <> 'date_reached'`),
    check("alert_rules_name_check", sql`char_length(${t.name}) between 1 and 120`),
    check("alert_rules_scope_check", sql`${t.scope} in ('table','personal')`),
    check("alert_rules_trigger_kind_check", sql`${t.triggerKind} in ('enters_view','date_reached','field_changed_to','number_crosses')`),
    check("alert_rules_channels_check", sql`cardinality(${t.channels}) > 0 and ${t.channels} <@ array['inbox','push','email','slack']::text[]`),
    check("alert_rules_slack_target_check", sql`not ('slack' = any(${t.channels})) or ${t.slackTarget} is not null`),
    check("alert_rules_message_template_check", sql`char_length(${t.messageTemplate}) <= 500`),
    check("alert_rules_status_check", sql`${t.status} in ('active','paused','broken')`),
  ],
);

export const alertRuleFires = pgTable(
  "alert_rule_fires",
  {
    id: id(),
    workspaceId: wsRef(),
    ruleId: uuid("rule_id").notNull().references(() => alertRules.id, { onDelete: "cascade" }),
    rowId: uuid("row_id").notNull(),
    rowTitle: text("row_title").notNull().default(""),
    fireKey: text("fire_key").notNull(),
    recipientsCount: integer("recipients_count").notNull().default(0),
    note: text("note"),
    /** People already told, and whether Slack was: a retry skips them. Null delivered_at: not finished. */
    told: uuid("told").array().notNull().default(sql`'{}'::uuid[]`),
    slackTold: boolean("slack_told").notNull().default(false),
    deliveredAt: stamp("delivered_at"),
    /** What the firing was judged on (a "me" view needs `before` per person). Cleared on delivery, never exported. */
    subject: jsonb("subject").$type<{ before: unknown; after: unknown; actorId: string | null }>(),
    firedAt: stamp("fired_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("alert_rule_fires_once").on(t.ruleId, t.rowId, t.fireKey),
    index("alert_rule_fires_rule").on(t.ruleId, t.firedAt.desc()),
    index("alert_rule_fires_ws").on(t.workspaceId),
    index("alert_rule_fires_pending").on(t.ruleId).where(sql`${t.deliveredAt} is null`),
  ],
);

export const alertRuleMutes = pgTable(
  "alert_rule_mutes",
  {
    ruleId: uuid("rule_id").notNull().references(() => alertRules.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    workspaceId: wsRef(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.userId] }), index("alert_rule_mutes_ws").on(t.workspaceId, t.userId)],
);

export const connections = pgTable(
  "connections",
  {
    id: id(),
    workspaceId: wsRef(),
    connectorKey: text("connector_key").notNull().$type<"slack" | "tally" | "github" | "exotel" | "knowlarity" | "whatsapp">(),
    name: text("name").notNull(),
    status: text("status").notNull().default("active").$type<"active" | "needs_attention" | "disconnected">(),
    scopes: text("scopes").array().notNull().default(emptyTexts),
    reach: jsonb("reach").notNull().default(emptyObject).$type<Record<string, unknown>>(),
    /** Never secrets: those are in connection_secrets. */
    config: jsonb("config").notNull().default(emptyObject).$type<Record<string, unknown>>(),
    /** Slack team, GitHub installation, WhatsApp phone number id. */
    externalId: text("external_id"),
    /** Tally and phone addresses: SHA-256 of the token. */
    tokenHash: text("token_hash"),
    lastOkAt: stamp("last_ok_at"),
    lastErrorAt: stamp("last_error_at"),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("connections_token_hash").on(t.tokenHash),
    uniqueIndex("connections_external").on(t.connectorKey, t.externalId).where(sql`${t.status} <> 'disconnected' and ${t.externalId} is not null`),
    index("connections_ws").on(t.workspaceId, t.connectorKey),
    check("connections_connector_key_check", sql`${t.connectorKey} in ('slack','tally','github','exotel','knowlarity','whatsapp')`),
    check("connections_status_check", sql`${t.status} in ('active','needs_attention','disconnected')`),
  ],
);

/** A secret-box sealed JSON object. Never exported, never in a response. */
export const connectionSecrets = pgTable(
  "connection_secrets",
  {
    connectionId: uuid("connection_id").primaryKey().references(() => connections.id, { onDelete: "cascade" }),
    workspaceId: wsRef(),
    sealed: text("sealed").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [index("connection_secrets_ws").on(t.workspaceId)],
);

export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: id(),
    workspaceId: wsRef(),
    direction: text("direction").notNull().$type<"in" | "out">(),
    name: text("name").notNull(),
    status: text("status").notNull().default("active").$type<"active" | "paused">(),
    /** Out: where to send. */
    url: text("url"),
    tableIds: uuid("table_ids").array().notNull().default(emptyUuids),
    events: text("events").array().notNull().default(emptyTexts).$type<("row.created" | "row.updated" | "row.deleted" | "comment.created")[]>(),
    /** In: the table written, the property that identifies a row, and payload key to property id or "title". */
    targetTableId: uuid("target_table_id").references(() => pages.id, { onDelete: "set null" }),
    keyPropId: uuid("key_prop_id"),
    fieldMap: jsonb("field_map").notNull().default(emptyObject).$type<Record<string, string>>(),
    /** In: SHA-256 of the address token. */
    tokenHash: text("token_hash"),
    sealedSecret: text("sealed_secret"),
    lastOkAt: stamp("last_ok_at"),
    lastError: text("last_error"),
    failingSince: stamp("failing_since"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("webhook_endpoints_token_hash").on(t.tokenHash),
    index("webhook_endpoints_ws").on(t.workspaceId, t.direction),
    index("webhook_endpoints_watch").on(t.workspaceId).where(sql`${t.direction} = 'out' and ${t.status} = 'active'`),
    check("webhook_endpoints_direction_check", sql`${t.direction} in ('in','out')`),
    check("webhook_endpoints_name_check", sql`char_length(${t.name}) between 1 and 120`),
    check("webhook_endpoints_status_check", sql`${t.status} in ('active','paused')`),
    check("webhook_endpoints_events_check", sql`${t.events} <@ array['row.created','row.updated','row.deleted','comment.created']::text[]`),
  ],
);

/** Every call in or out through a connection or an endpoint (exactly one). Never content or secrets. Kept 90 days. */
export const connectorEvents = pgTable(
  "connector_events",
  {
    id: id(),
    workspaceId: wsRef(),
    connectionId: uuid("connection_id").references(() => connections.id, { onDelete: "cascade" }),
    endpointId: uuid("endpoint_id").references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    direction: text("direction").notNull().$type<"in" | "out">(),
    status: text("status").notNull().$type<"ok" | "refused" | "failed">(),
    summary: text("summary").notNull(),
    rowIds: uuid("row_ids").array().notNull().default(emptyUuids),
    externalEventId: text("external_event_id"),
    at: stamp("at").notNull().defaultNow(),
    /** An incoming call or message not yet worked on (sealed); null once done. src/server/connectors/inbox.ts */
    work: text("work"),
    attempts: smallint("attempts").notNull().default(0),
    nextAt: stamp("next_at"),
  },
  (t) => [
    index("connector_events_due").on(t.nextAt).where(sql`${t.nextAt} is not null`),
    uniqueIndex("connector_events_connection_replay").on(t.connectionId, t.externalEventId).where(sql`${t.status} = 'ok'`),
    uniqueIndex("connector_events_endpoint_replay").on(t.endpointId, t.externalEventId).where(sql`${t.status} = 'ok'`),
    index("connector_events_ws").on(t.workspaceId, t.at.desc()),
    check("connector_events_one_parent_check", sql`num_nonnulls(${t.connectionId}, ${t.endpointId}) = 1`),
    check("connector_events_direction_check", sql`${t.direction} in ('in','out')`),
    check("connector_events_status_check", sql`${t.status} in ('ok','refused','failed')`),
    check("connector_events_summary_check", sql`char_length(${t.summary}) <= 300`),
  ],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    workspaceId: wsRef(),
    endpointId: uuid("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    /** Stable across retries. */
    eventId: uuid("event_id").notNull(),
    event: text("event").notNull(),
    rowId: uuid("row_id"),
    payload: jsonb("payload").notNull().$type<Record<string, unknown>>(),
    status: text("status").notNull().default("queued").$type<"queued" | "ok" | "failed">(),
    attempts: smallint("attempts").notNull().default(0),
    nextAt: stamp("next_at"),
    responseStatus: integer("response_status"),
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: stamp("finished_at"),
  },
  (t) => [
    uniqueIndex("webhook_deliveries_once").on(t.endpointId, t.eventId),
    index("webhook_deliveries_due").on(t.nextAt).where(sql`${t.status} = 'queued'`),
    index("webhook_deliveries_recent").on(t.endpointId, t.createdAt.desc()),
    index("webhook_deliveries_ws").on(t.workspaceId),
    check("webhook_deliveries_status_check", sql`${t.status} in ('queued','ok','failed')`),
  ],
);

export const workflows = pgTable(
  "workflows",
  {
    id: id(),
    workspaceId: wsRef(),
    name: text("name").notNull(),
    status: text("status").notNull().default("draft").$type<"draft" | "active" | "paused">(),
    /** The graph being edited (src/lib/automations/types.ts DraftGraph). */
    draft: jsonb("draft").notNull().default(sql`'{"nodes":[],"edges":[]}'::jsonb`).$type<Record<string, unknown>>(),
    publishedVersionId: uuid("published_version_id").references((): AnyPgColumn => workflowVersions.id, { onDelete: "set null" }),
    /* copied from the published graph's trigger node, for matching */
    triggerKind: text("trigger_kind").$type<"enters_view" | "date_reached" | "field_changed_to" | "number_crosses" | "form_submitted" | "webhook" | "schedule">(),
    triggerTableId: uuid("trigger_table_id").references(() => pages.id, { onDelete: "set null" }),
    triggerConfig: jsonb("trigger_config").$type<Record<string, unknown>>(),
    /** schedule: when next due. date_reached: the end of the last window checked. */
    nextRunAt: stamp("next_run_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("workflows_ws").on(t.workspaceId),
    index("workflows_watch").on(t.triggerTableId).where(sql`${t.status} = 'active'`),
    index("workflows_due").on(t.nextRunAt).where(sql`${t.status} = 'active'`),
    check("workflows_name_check", sql`char_length(${t.name}) between 1 and 120`),
    check("workflows_status_check", sql`${t.status} in ('draft','active','paused')`),
    check("workflows_trigger_kind_check", sql`${t.triggerKind} in ('enters_view','date_reached','field_changed_to','number_crosses','form_submitted','webhook','schedule')`),
  ],
);

export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: id(),
    workspaceId: wsRef(),
    workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    graph: jsonb("graph").notNull().$type<Record<string, unknown>>(),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("workflow_versions_number").on(t.workflowId, t.number), index("workflow_versions_ws").on(t.workspaceId)],
);

export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: id(),
    workspaceId: wsRef(),
    workflowId: uuid("workflow_id").notNull().references(() => workflows.id, { onDelete: "cascade" }),
    versionId: uuid("version_id").notNull().references(() => workflowVersions.id, { onDelete: "cascade" }),
    /** Unique per workflow: the same event never starts two runs. */
    triggerKey: text("trigger_key").notNull(),
    rowId: uuid("row_id"),
    context: jsonb("context").notNull().default(emptyObject).$type<Record<string, unknown>>(),
    status: text("status").notNull().default("running").$type<"running" | "waiting" | "done" | "failed" | "cancelled">(),
    startedAt: stamp("started_at").notNull().defaultNow(),
    finishedAt: stamp("finished_at"),
    error: text("error"),
  },
  (t) => [
    uniqueIndex("workflow_runs_trigger").on(t.workflowId, t.triggerKey),
    index("workflow_runs_recent").on(t.workflowId, t.startedAt.desc()),
    index("workflow_runs_row").on(t.workflowId, t.rowId, t.startedAt).where(sql`${t.rowId} is not null`),
    index("workflow_runs_waiting_row").on(t.rowId).where(sql`${t.status} = 'waiting'`),
    index("workflow_runs_ws").on(t.workspaceId),
    check("workflow_runs_status_check", sql`${t.status} in ('running','waiting','done','failed','cancelled')`),
  ],
);

export const workflowSteps = pgTable(
  "workflow_steps",
  {
    id: id(),
    workspaceId: wsRef(),
    runId: uuid("run_id").notNull().references(() => workflowRuns.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    status: text("status").notNull().default("queued").$type<"queued" | "running" | "waiting" | "done" | "failed" | "skipped">(),
    input: jsonb("input").$type<Record<string, unknown>>(),
    output: jsonb("output").$type<Record<string, unknown>>(),
    attempts: smallint("attempts").notNull().default(0),
    error: text("error"),
    nextAt: stamp("next_at"),
    resumeAt: stamp("resume_at"),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    taskRowId: uuid("task_row_id").references(() => pages.id, { onDelete: "set null" }),
    decision: text("decision").$type<"approved" | "rejected">(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("workflow_steps_node").on(t.runId, t.nodeId),
    index("workflow_steps_next").on(t.nextAt).where(sql`${t.status} in ('queued','running','waiting')`),
    index("workflow_steps_unset").on(t.createdAt).where(sql`${t.nextAt} is null and ${t.status} in ('queued','running')`),
    index("workflow_steps_started").on(t.workspaceId, t.updatedAt).where(sql`${t.attempts} > 0`),
    index("workflow_steps_ws").on(t.workspaceId, t.assigneeId),
    check("workflow_steps_status_check", sql`${t.status} in ('queued','running','waiting','done','failed','skipped')`),
    check("workflow_steps_decision_check", sql`${t.decision} in ('approved','rejected')`),
  ],
);
/* end 7.9 */

/** 7.9 big tables: what each old value becomes while a column is retyped in pieces (src/server/table-work.ts). */
export const tableWorkValues = pgTable(
  "table_work_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    tableId: uuid("table_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    /** The item of pages.page_options.pending these belong to. */
    workId: uuid("work_id").notNull(),
    was: jsonb("was").notNull(),
    becomes: jsonb("becomes"),
  },
  (t) => [index("table_work_values_was").on(t.workId, sql`md5(${t.was}::text)`), index("table_work_values_table").on(t.tableId), index("table_work_values_ws").on(t.workspaceId)],
);

/** 7.2: the fields large tables were filtered or sorted by (server/view-indexes.ts makes their indexes). */
export const viewIndexes = pgTable(
  "view_indexes",
  {
    databaseId: uuid("database_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    timeZone: text("time_zone").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.databaseId, t.field] })],
);

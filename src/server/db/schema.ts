/*
 * 7.1 Workspace and pages: the first slice of the data model (v2 spec, 7.1.md).
 * Tenancy is deferred (PBS review meeting, 14 Dec), so there is one seeded workspace and no RLS yet,
 * but every workspace-owned table already carries workspace_id so 7.0 can add RLS without a rewrite.
 * Not yet here: blocks (derived copy for search), versions, tags, comments, mentions, templates.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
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
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { PropOption, PropType } from "@/lib/db-props";
import type { Definition } from "@/lib/db-templates";
import type { PageOptions } from "@/lib/page-options";
import type { TemplatePage } from "@/lib/page-templates";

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
});

export const users = pgTable("users", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Job title, e.g. "CTO". Not a permission: workspace roles come with 7.6. */
  jobTitle: text("job_title"),
  employeeId: text("employee_id"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  /** Per-person preferences, flat keys like settings.json (src/lib/appearance.ts). */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
});

export const teamspaceVisibility = pgEnum("teamspace_visibility", ["open", "closed", "private"]);
/** Notion's teamspace roles (src/lib/teamspace-roles.ts). */
export const teamspaceRole = pgEnum("teamspace_role", ["owner", "member", "viewer", "guest"]);
export const teamspaceStatus = pgEnum("teamspace_status", ["planning", "active", "on_hold", "done"]);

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
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /** Per-teamspace switch for the progress bar and %. */
  showProgress: boolean("show_progress").notNull().default(false),
  /** Header cover, same values as pages.cover_url (src/lib/page-options.ts). */
  coverUrl: text("cover_url"),
  coverPosition: integer("cover_position").notNull().default(50),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  /** Uploaded icon, "/api/files/<uuid>". Wins over icon_emoji (src/lib/teamspace-icon.ts). */
  iconUrl: text("icon_url"),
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
    /** 7.2: a database is a page whose children are its rows (database_props holds its columns). */
    kind: text("kind").notNull().default("page").$type<"page" | "database">(),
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
  },
  (t) => [
    check("pages_home", sql`${t.teamspaceId} is not null or ${t.ownerId} is not null`),
    check("pages_not_own_parent", sql`${t.parentId} is distinct from ${t.id}`),
    index("pages_siblings").on(t.teamspaceId, t.ownerId, t.parentId, t.position),
    index("pages_parent").on(t.parentId),
    index("pages_trash_root").on(t.trashRootId),
  ],
);

/** Page body: one Yjs document per page, the source of truth (v2 spec, DR-3). Written by server/collab.ts. */
export const pageDocs = pgTable("page_docs", {
  pageId: uuid("page_id").primaryKey().references(() => pages.id, { onDelete: "cascade" }),
  state: bytea("state").notNull(),
  updatedAt: updatedAt(),
});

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
  storageKey: text("storage_key").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index("files_page").on(t.pageId)]);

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
  },
  (t) => [index("database_props_order").on(t.databasePageId, t.position)],
);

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
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<"mention" | "comment_mention">(),
    sourceId: text("source_id").notNull(),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.sourceId] }), index("notifications_inbox").on(t.userId, t.createdAt)],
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
export const pageLevel = pgEnum("page_level", ["view", "comment", "edit", "full"]);

/** A page shared with one person or with every member of a teamspace. Subpages inherit it (src/lib/access.ts). */
export const pageShares = pgTable(
  "page_shares",
  {
    id: id(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    teamspaceId: uuid("teamspace_id").references(() => teamspaces.id, { onDelete: "cascade" }),
    level: pageLevel("level").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    check("page_shares_one_principal", sql`(${t.userId} is null) <> (${t.teamspaceId} is null)`),
    uniqueIndex("page_shares_user").on(t.pageId, t.userId),
    uniqueIndex("page_shares_teamspace").on(t.pageId, t.teamspaceId),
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
  },
  (t) => [index("share_links_page").on(t.pageId), check("share_links_level", sql`${t.level} in ('view', 'comment')`)],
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
  },
  (t) => [index("audit_log_page").on(t.pageId, t.createdAt), index("audit_log_workspace").on(t.workspaceId, t.createdAt)],
);

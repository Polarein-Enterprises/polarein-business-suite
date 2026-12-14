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
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { PropOption, PropType } from "@/lib/db-props";
import type { Definition } from "@/lib/db-templates";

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
export const teamspaceRole = pgEnum("teamspace_role", ["owner", "member"]);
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
  showProgress: boolean("show_progress").notNull().default(true),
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
  },
  (t) => [primaryKey({ columns: [t.teamspaceId, t.userId] })],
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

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
import type { HeroPos, PageOptions } from "@/lib/page-options";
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
  /** Workspace settings, flat keys (Settings ▸ Workspace). "email": delivery setup (src/server/mailer.ts), its SMTP password encrypted. */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  /** Set by Delete organisation (an owner): hidden from members at once, cancellable by an owner for 7 days, then purged by scripts/purge-workspaces.ts. */
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
},(t) => [uniqueIndex("users_workspace_email").on(t.workspaceId, t.email), index("users_email").on(t.email)]);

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
    kind: text("kind").notNull().default("page").$type<"page" | "database" | "synced" | "dashboard">(),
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
    /* 1D: table engine (workspace-plan §3.7) */
    /** A row's stored formula/rollup results keyed by database_props.id (src/server/table-engine.ts). Volatile formulas are not stored. */
    computed: jsonb("computed").$type<Record<string, unknown>>(),
    /** A row's number within its table (unique ID property, "PAY-7"); assigned on insert. */
    rowNumber: integer("row_number"),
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
    /* 1D: table engine (workspace-plan §3.7) */
    /** Per-type settings (PropConfig in src/lib/props/types.ts): number format, date format, formula text/ast/deps… */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    description: text("description"),
    /* end 1D */
  },
  (t) => [index("database_props_order").on(t.databasePageId, t.position)],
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
    /** sent_to_you: someone sent this page, block, row or comment (Send dialog); show: "Show to…", which also toasts. */
    kind: text("kind").notNull().$type<"mention" | "comment_mention" | "sent_to_you" | "show" | "reminder">(),
    sourceId: text("source_id").notNull(),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** For sent_to_you and show: what was sent (src/lib/send.ts NotificationDetail). */
    detail: jsonb("detail").$type<{ subject?: string; message?: string; blockId?: string; label?: string }>(),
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
/** One row per person per page per day; count is how many times they opened it that day (src/server/analytics.ts). */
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
/* end 5B */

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
    enabled: boolean("enabled").notNull().default(true),
    notifyOwners: boolean("notify_owners").notNull().default(true),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("database_forms_db").on(t.databasePageId, t.createdAt)],
);
/* end 7.2.11 */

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
  },
  (t) => [index("sessions_email").on(t.email)],
);
/** One-time email sign-in links: id is sha256(token); deleted when used, dead after expires_at. */
export const loginTokens = pgTable("login_tokens", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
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
  },
  (t) => [index("teams_workspace").on(t.workspaceId)],
);
export const teamMembers = pgTable(
  "team_members",
  {
    teamId: uuid("team_id").notNull().references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index("team_members_user").on(t.userId)],
);

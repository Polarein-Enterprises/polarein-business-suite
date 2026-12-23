/*
 * 7.6 page access (AC-3, AC-4, AC-5). Pure rules shared by the server (src/server/access.ts) and the share popover.
 * A person's level on a page is the highest of:
 * - their teamspace role (owner → full, member → edit, viewer → view, guest → nothing), or full on their own My pages;
 * - for every principal they are (themselves, each teamspace they belong to): the closest share on the page or an
 *   ancestor. Closest wins, so a subpage can override a parent's share in either direction.
 * A page that stops inheriting cuts everything above it, the teamspace role included (teamspace owners and the
 * My pages owner keep full, so a page can't be locked out). A row (a page in a table) follows its table: it can't
 * stop inheriting, and its own shares only ever add (max with the table's), never take away.
 */
import { canManageOrg, type OrgRole } from "./org";
import type { TeamspaceRole } from "./teamspace-roles";
import { zonedToUtc } from "./reminders";

export const LEVELS = ["view", "comment", "edit", "full"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_LABEL: Record<Level, string> = { full: "Full access", edit: "Can edit", comment: "Can comment", view: "Can view" };
/** 7.1 Google-style names for the picker (Full access stays for people who already have it). */
export const ROLE_LABEL: Record<Level, string> = { full: "Full access", edit: "Editor", comment: "Commenter", view: "Viewer" };
/** What "Anyone with the link" and "Anyone in the workspace" can be. Signed-out visitors never get more than comment. */
export const LINK_LEVELS = ["view", "comment", "edit"] as const satisfies readonly Level[];
export type LinkLevel = (typeof LINK_LEVELS)[number];

export const rank = (l: Level | null | undefined) => (l ? LEVELS.indexOf(l) + 1 : 0);
export const atLeast = (have: Level | null | undefined, need: Level) => rank(have) >= rank(need);
export const maxLevel = (a: Level | null | undefined, b: Level | null | undefined): Level | null => (rank(a) >= rank(b) ? (a ?? null) : (b ?? null));

/** 7.6 AC-6 (Q1): a client is a guest that belongs to a client company. Guests without a company keep the member-and-guest rules. */
export const isClient = (u: { role: OrgRole; clientCompanyId?: string | null }) => u.role === "guest"; // Aman 22 Dec: every guest is a client; a company is only a label
/** 7.6 AC-6 (Q9): a client's level on a page they were given directly: the share's level, never above the organisation's client maximum or Comment. */
export function clientLevel(shared: Level | null | undefined, clientMax: Level): Level | null {
  if (!shared) return null;
  const cap = rank(clientMax) < rank("comment") ? clientMax : "comment";
  return rank(shared) < rank(cap) ? shared : cap;
}

/** 7.1: who may change sharing. Full access always; Editors when the page's "Editors can change permissions and share" is on. */
export const canShare = (level: Level | null | undefined, editorsCanShare: boolean) => atLeast(level, "full") || (atLeast(level, "edit") && editorsCanShare);
/** 7.1: export, print and make a copy. Editors always; Viewers and Commenters while "can see the option to download, print, and copy" is on. */
export const canDownload = (level: Level | null | undefined, viewersCanDownload: boolean) => atLeast(level, "edit") || (atLeast(level, "view") && viewersCanDownload);
/** 7.1: a share on Viewer or Commenter may end on a day; Editor and Full access never expire. */
export const canExpire = (l: Level) => l === "view" || l === "comment";
/*
 * A share's or link's last day (R34-8): a day in the organisation's time zone, stored as the instant it ends (timestamptz).
 * expiryFor saves, expiryDay shows. Never slice the stored instant: that is the day in UTC.
 */
export const expiryFor = (day: string | null | undefined, timeZone: string): Date | null =>
  day ? new Date(zonedToUtc(`${day}T23:59`, timeZone)!.getTime() + 59_000) : null;

const wall = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(at);

/** The day to show and to send back. Dates stored earlier ended at 23:59:59 on the server's clock: they keep that day. */
export function expiryDay(at: Date, timeZone: string): string {
  const here = wall(at, timeZone);
  if (!here.endsWith("23:59:59")) {
    const server = wall(at, new Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (server.endsWith("23:59:59")) return server.slice(0, 10);
  }
  return here.slice(0, 10);
}

/** What to store when `day` is sent for a share that ends at `current`: the same day leaves the stored moment alone. */
export const keepExpiry = (current: Date | null, day: string | null | undefined, timeZone: string): Date | null =>
  current && day && expiryDay(current, timeZone) === day ? current : expiryFor(day, timeZone);
export const isLive = (s: { expiresAt: Date | null }, now = Date.now()) => !s.expiresAt || s.expiresAt.getTime() > now;

export function roleLevel(role: TeamspaceRole | null | undefined): Level | null {
  return role === "owner" ? "full" : role === "member" ? "edit" : role === "viewer" ? "view" : null;
}

/** One page of the chain, page first then its ancestors. `principal` is "user:<id>", "ts:<id>", "team:<id>" (7.6 group) or "ws" (anyone in the workspace). */
export type ChainNode = { id: string; restricted: boolean; isRow: boolean; shares: { principal: string; level: Level }[] };
export type Grant = { level: Level; pageId: string };

/**
 * Each principal's level on chain[0] and the page it comes from, plus whether a page in the chain stops
 * inheriting (then the teamspace role no longer applies).
 */
export function principalLevels(chain: ChainNode[]): { grants: Map<string, Grant>; cut: boolean } {
  const grants = new Map<string, Grant>();
  const settled = new Set<string>();
  let cut = false;
  for (const node of chain) {
    for (const s of node.shares) {
      if (settled.has(s.principal)) continue;
      const prev = grants.get(s.principal);
      if (!prev || rank(s.level) > rank(prev.level)) grants.set(s.principal, { level: s.level, pageId: node.id });
      // A row's share adds to whatever the table gives; any other page's share is the closest one and settles it.
      if (!node.isRow) settled.add(s.principal);
    }
    if (node.restricted && !node.isRow) {
      cut = true;
      break;
    }
  }
  return { grants, cut };
}

export type AccessSource = "teamspace" | "owner" | "direct" | "inherited" | "link";

/**
 * The person's level on chain[0]. `chain` holds only shares that apply to them; `base` is their teamspace role's
 * level (or full for the My pages owner) and `keepsBase` says whether it survives a page that stops inheriting.
 */
export function effectiveAccess(input: { chain: ChainNode[]; base: Level | null; keepsBase: boolean; baseSource?: "teamspace" | "owner" }): {
  level: Level | null;
  source: AccessSource | null;
  fromPageId?: string;
} {
  const { grants, cut } = principalLevels(input.chain);
  let best: { level: Level | null; source: AccessSource | null; fromPageId?: string } = { level: null, source: null };
  const base = cut && !input.keepsBase ? null : input.base;
  if (base) best = { level: base, source: input.baseSource ?? "teamspace" };
  for (const g of grants.values()) {
    if (rank(g.level) > rank(best.level)) best = { level: g.level, source: g.pageId === input.chain[0]?.id ? "direct" : "inherited", fromPageId: g.pageId };
  }
  return best;
}

/*
 * Organisation roles on teamspaces (docs/org-settings-spec.md §2.2, items 13 and 21). Guests see only the
 * teamspaces they're in; everyone else also sees open ones. Teamspace owners and organisation owners/admins
 * manage a teamspace's settings and people; members keep editing its content.
 */
export const seesTeamspace = (orgRole: OrgRole, t: { isMember: boolean; visibility: "open" | "closed" | "private" }) => t.isMember || (orgRole !== "guest" && t.visibility === "open");
export const canManageTeamspace = (orgRole: OrgRole, tsRole: TeamspaceRole | null | undefined) => canManageOrg(orgRole) || tsRole === "owner";
export const MANAGE_TEAMSPACE_ONLY = "Only teamspace owners and organisation admins can change this teamspace's settings and people.";

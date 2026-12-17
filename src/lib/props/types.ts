import type { FilterGroup } from "@/lib/views/spec"; // 1C defines it (§3.4)
export type PropType = "title"|"text"|"number"|"select"|"multi_select"|"status"|"date"|"person"|"files"|"checkbox"
  |"url"|"email"|"phone"|"duration"|"formula"|"relation"|"rollup"|"created_time"|"created_by"|"edited_time"|"edited_by"|"unique_id"|"button"|"subtable"
  |"rating"|"progress"|"currency"|"time"|"place"|"verification"|"approval"|"sla"|"status_history"|"color"|"icon"|"barcode"|"signature"|"vote";
export type OptionColor = "gray"|"blue"|"pink"|"olive"|"teal"|"green"|"amber"|"red"|"purple"|"orange";
export type PropOption = { id: string; name: string; color: OptionColor; group?: "todo"|"in_progress"|"complete";
  /** Who created the option and when (set by the server; absent on options made before the workspace library: shown as Unknown). */
  createdBy?: string|null; createdAt?: string };
export type NumberFormat = { kind: "number"|"commas"|"percent"|"currency"; currency?: string /* ISO 4217 */; decimals?: number|null /* null = auto */;
  grouping?: "indian"|"international"|"none"; display?: "number"|"bar"|"ring"; divideBy?: number; color?: OptionColor };
export type FType = "number"|"text"|"boolean"|"date"|"person"|"page"|"list"|"empty";
/**
 * The table's title settings, kept on its primary column (the one that carries `title`, else the type "title" one).
 * A table without it behaves exactly as before: the title column is the row page's own name, editable.
 */
export type TitleConfig = {
  /** "{<propId>} – {<propId>}": column ids in braces; backslash escapes a brace or backslash. Set: the title is derived from it. */
  template?: string;
  /** Shown when every part is empty. Default "Untitled". */
  fallback?: string;
  prefix?: string;
  suffix?: string;
  date?: "full"|"dmy"|"mdy"|"ymd"|"relative"|"month";
  number?: NumberFormat;
  person?: "name"|"initials";
  /** Derive titles for new rows too (default true). False: only when a source column is edited. */
  autoFill?: boolean;
  /** The row page heading: the derived title, or the unformatted values (default "title"). */
  heading?: "title"|"raw";
};
export type PropConfig = {
  title?: TitleConfig;
  /** The label's icon: an emoji or "icon:<name>" (src/lib/teamspace-icon.ts); unset = the type's own icon. */
  icon?: string;
  number?: NumberFormat;
  date?: { format: "full"|"dmy"|"mdy"|"ymd"|"relative"|"month"; time: "none"|"12h"|"24h"; range: boolean };
  person?: { limit: 1|null };
  text?: { multiline: boolean };
  files?: { max: number };
  uniqueId?: { prefix: string };                       // A–Z0–9, 0–8 chars
  formula?: { text: string; ast: unknown; deps: string[]; type: FType; volatile: boolean; error: string|null; format?: NumberFormat; /** Display only: the cell also shows the formula as an equation. */ latex?: boolean };
  /** `parentItem` / `blockedBy` (L1): the "Parent item" side of sub-items, the "Blocked by" side of dependencies. */
  relation?: { databaseId: string; pairedPropId: string|null; limit: 1|null; parentItem?: boolean; blockedBy?: boolean; /** Name for the column a new two-way relation ("auto") adds on the target table; not stored. */ pairedName?: string; /** "Allow several" for the other side of a two-way relation: 1 or null; applied on save, not stored here. */ pairedLimit?: 1|null }; // Phase 3
  /** 7.2.5: a relation that links any of these kinds of object (pages, tables, rows, dashboards, meetings, teamspaces, people) instead of one table's rows; one-way. */
  links?: { kinds: ("page"|"table"|"row"|"dashboard"|"meeting"|"teamspace"|"person")[] };
  rollup?: { relationPropId: string; targetPropId: string; fn: CalcFn; filter?: FilterGroup; format?: NumberFormat; /** The target column's type, set on save (a duration target shows hh:mm). */ targetType?: PropType; /** TB-6 (9): set while the source table is in Trash: the rollup keeps its last value. */ paused?: boolean; /** TB-6 (9): names of deleted properties this rollup read, so its error can name them. */ gone?: Record<string, string> }; // Phase 3
  /** The template every row's table is made from (src/lib/subtable.ts SUBTABLE_TEMPLATES); a new column starts as a checklist. */
  subtable?: { template: string };
  /** The "more" types (src/lib/props/more.ts). */
  rating?: { max: number; icon: "star"|"heart"|"flag" };
  progress?: { display: "bar"|"ring"; /** A rollup, formula, number or checkbox column to read the percentage from. */ source?: string };
  currency?: { code: string; perCell: boolean; decimals?: number|null; grouping?: "indian"|"international"|"none" };
  time?: { hour12: boolean };
  verification?: { expiryDays: number|null };
  approval?: { approvers: string[] };
  sla?: { from: string /* a date column's id, or "created" */; targetMinutes: number; riskPct: number };
  statusHistory?: { statusPropId: string };
  barcode?: { format: "qr"|"code39" };
  button?: { label: string; actions: unknown[] };                                         // Phase 4
};
export type Prop = { id: string; name: string; type: PropType; options: PropOption[]; config: PropConfig; description: string|null };
export type RowMeta = { createdAt: string; createdBy: string; createdVia?: string | null; editedAt: string|null; editedBy: string|null; number: number|null };
export type Row = { id: string; title: string; props: Record<string, unknown>; computed: Record<string, unknown>; meta: RowMeta };
export type CalcFn = "count_all"|"count_values"|"count_unique"|"count_empty"|"count_not_empty"|"percent_empty"|"percent_not_empty"
  |"sum"|"average"|"median"|"min"|"max"|"range"|"earliest"|"latest"|"date_range"|"checked"|"unchecked"|"percent_checked"|"percent_unchecked"|"show_original"|"show_unique";
